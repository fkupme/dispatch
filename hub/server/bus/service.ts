import { q, one, tx } from '../utils/db'
import { emit, waitEvent } from '../utils/events'
import { type Ctx, HubError, need } from './core'

// Долгий запрос держим меньше минуты: так его не оборвёт прокси перед удалённым хабом.
const waitMs = (ctx: Ctx) => Math.min(Number(ctx.query.wait ?? 25) || 25, 50) * 1000

async function poll(ctx: Ctx, kind: 'ring' | 'summary'): Promise<void> {
  await q(
    `insert into service_polls (system_id, kind, at) values ($1, $2, now())
     on conflict (system_id, kind) do update set at = now()`,
    [ctx.sys.id, kind],
  )
  // Служебная сессия висит в долгом запросе и хуков не вызывает: её опрос и есть признак жизни.
  if (ctx.session) {
    await q("update incarnations set last_seen_at = now() where system_id = $1 and cc_session_id = $2 and state <> 'ended'", [ctx.sys.id, ctx.session])
  }
}

const RING_TEXT = 'Звонок хаба: у тебя есть входящие. Ничего не отвечай на это сообщение, входящие придут сами следующим шагом.'

/**
 * Слушатель забирает следующий звонок. Заодно сообщает исход предыдущего:
 * так одно пробуждение слушателя закрывает оба действия.
 */
export async function nextRing(ctx: Ctx) {
  await poll(ctx, 'ring')
  if (ctx.query.done) {
    const ok = ctx.query.result !== 'fail'
    // Исход «отправлен» ничего не меняет: звонок закроет доставка. Отказ отправки фиксируем сразу.
    if (!ok) {
      await q("update rings set state = 'failed', done_at = now(), note = $3 where id = $1 and system_id = $2 and state = 'sent'", [
        Number(ctx.query.done),
        ctx.sys.id,
        String(ctx.query.note ?? 'слушатель не смог отправить').slice(0, 300),
      ])
    }
  }
  const deadline = Date.now() + waitMs(ctx)
  for (;;) {
    const ring = await tx(async (c) => {
      const r = await c.one<{ id: number; app_session_id: string; agent_id: number; attempt: number }>(
        `select id, app_session_id, agent_id, attempt from rings
          where system_id = $1 and state = 'queued' order by id limit 1 for update skip locked`,
        [ctx.sys.id],
      )
      if (!r) return null
      await c.q("update rings set state = 'sent', sent_at = now() where id = $1", [r.id])
      const a = await c.one<{ name: string }>('select name from agents where id = $1', [r.agent_id])
      await emit(ctx.sys.id, 'ring_sent', { ring: r.id, agent: r.agent_id }, c)
      return { id: r.id, to: r.app_session_id, agent: a?.name ?? '', attempt: r.attempt, message: RING_TEXT }
    })
    if (ring) return { ring }
    const left = deadline - Date.now()
    if (left <= 0) return { ring: null }
    await waitEvent((e) => e.system_id === ctx.sys.id && e.kind === 'ring', left)
  }
}

/**
 * Сессия выжимок забирает следующее сообщение и заодно сдаёт выжимку предыдущего.
 * Отдаём только текст: без отправителя, адресата и контекста проекта.
 */
export async function nextSummary(ctx: Ctx) {
  await poll(ctx, 'summary')
  const b = ctx.body ?? {}
  if (b.done) {
    const text = need(b.text, 'текст выжимки').replace(/\s+/g, ' ').slice(0, 400)
    const row = await one<{ message_id: number }>(
      `update summaries set state = 'ready', text = $2, model = $3, ready_at = now()
        where message_id = $1 and state in ('taken', 'pending')
          and exists (select 1 from messages m where m.id = $1 and m.system_id = $4)
        returning message_id`,
      [Number(b.done), text, String(b.model ?? 'haiku'), ctx.sys.id],
    )
    if (row) await emit(ctx.sys.id, 'summary', { message: row.message_id })
  }
  const deadline = Date.now() + waitMs(ctx)
  for (;;) {
    const next = await tx(async (c) => {
      // Взятое и не сданное за пять минут возвращается в очередь.
      const s = await c.one<{ message_id: number }>(
        `select s.message_id from summaries s join messages m on m.id = s.message_id
          where m.system_id = $1 and (s.state = 'pending' or (s.state = 'taken' and s.taken_at < now() - interval '5 minutes'))
          order by s.message_id limit 1 for update of s skip locked`,
        [ctx.sys.id],
      )
      if (!s) return null
      await c.q("update summaries set state = 'taken', taken_at = now() where message_id = $1", [s.message_id])
      const m = await c.one<{ body: string }>('select body from messages where id = $1', [s.message_id])
      return { id: s.message_id, body: m!.body }
    })
    if (next) return { message: next }
    const left = deadline - Date.now()
    if (left <= 0) return { message: null }
    await waitEvent((e) => e.system_id === ctx.sys.id && e.kind === 'summary_pending', left)
  }
}

/** Владелец пометил выжимку ошибочной: её нужно сделать заново. */
export async function flagSummary(systemId: number, messageId: number, reason?: unknown) {
  if (!Number.isInteger(messageId)) throw new HubError(400, 'Нужен номер сообщения, выжимку которого помечаем.')
  const why = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : null
  const row = await one(
    `update summaries set state = 'flagged', flag_reason = $3, flagged_at = now() where message_id = $1
        and exists (select 1 from messages m where m.id = $1 and m.system_id = $2) returning message_id`,
    [messageId, systemId, why],
  )
  if (!row) throw new HubError(404, `Нет выжимки для сообщения #${messageId}.`)
  await emit(systemId, 'summary', { message: messageId, flagged: true })
  return { flagged: messageId, reason: why }
}
