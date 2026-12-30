import { type Q, tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Incarnation, type Sys, TYPE_LABEL, setting } from './core'

// Хук может подложить в контекст не больше 10 000 знаков. Оставляем запас.
export const CONTEXT_CAP = 9000

interface PendingRow {
  delivery_id: number
  id: number
  type: string
  body: string
  from_name: string | null
  thread_id: number
  thread_title: string
  task_key: string | null
}

/**
 * Забирает недоставленные сообщения агента и помечает их доставленными.
 * Вызывается из хука: сообщение считается доставленным, когда его текст попал в контекст сессии.
 */
export async function takeDeliveries(sys: Sys, inc: Incarnation, via: string, cap = CONTEXT_CAP): Promise<string | null> {
  if (!inc.agent_id || inc.end_reason === 'replaced') return null
  return tx(async (c) => {
    const rows = await c.q<PendingRow>(
      `select d.id as delivery_id, m.id, m.type, m.body, a.name as from_name,
              t.id as thread_id, t.title as thread_title, k.key as task_key
         from deliveries d
         join messages m on m.id = d.message_id
         join threads t on t.id = m.thread_id
         left join agents a on a.id = m.from_agent_id
         left join tasks k on k.id = t.task_id
        where d.to_agent_id = $1 and d.state = 'pending' and m.cancelled_at is null
        order by m.id
        for update of d skip locked`,
      [inc.agent_id],
    )
    if (!rows.length) return null

    await c.q(
      `update deliveries set state = 'delivered', via = $2, incarnation_id = $3, delivered_at = now()
        where id = any($1::bigint[])`,
      [rows.map((r) => r.delivery_id), via, inc.id],
    )
    // Сессия вышла на связь: открытые звонки закрываем, пометку «недоступен» снимаем.
    await c.q(
      `update rings set state = 'answered', done_at = now()
        where agent_id = $1 and state in ('queued', 'sent')`,
      [inc.agent_id],
    )
    await c.q('update agents set unreachable = false where id = $1 and unreachable', [inc.agent_id])
    await emit(sys.id, 'delivered', { agent: inc.agent_id, messages: rows.map((r) => r.id), via }, c)
    return render(rows, cap)
  })
}

function render(rows: PendingRow[], cap: number): string {
  const head = `[Хаб] Входящие сообщения: ${rows.length}. Ответить: hub say --reply-to <номер> "текст".`
  const parts: string[] = [head]
  let budget = cap - head.length
  rows.forEach((r, i) => {
    const where = [`ветка ${r.thread_id}${r.thread_title ? ` «${r.thread_title}»` : ''}`]
    if (r.task_key) where.push(`задача ${r.task_key}`)
    const title = `#${r.id} ${TYPE_LABEL[r.type] ?? r.type} от ${r.from_name ?? 'хаба'} · ${where.join(' · ')}`
    // 60 знаков оставляем на пометку об обрезке.
    // Делим остаток поровну между оставшимися сообщениями, чтобы длинное не вытеснило следующие.
    const share = Math.max(300, Math.floor(budget / (rows.length - i)) - title.length - 60)
    const body =
      r.body.length <= share
        ? r.body
        : `${r.body.slice(0, share)}…\n[обрезано, полный текст: hub read ${r.id}]`
    const block = `${title}\n${body}`
    parts.push(block)
    budget -= block.length + 5
  })
  return parts.join('\n---\n')
}

/**
 * Создаёт звонки для агентов, которым есть что доставить, и перезванивает тем, кто не ответил.
 * Запускается по таймеру и сразу после отправки сообщения.
 */
/**
 * Агент занят своим прогоном: стоит в очереди или уже гоняет команду. Его сессия работает внутри
 * вызова инструмента и получит входящие на следующем шаге, звонок ей сейчас ничего не даст.
 */
const BUSY_RUN = `(exists (select 1 from heavy_runs h where h.agent_id = a.id and h.state in ('waiting', 'running'))
               or exists (select 1 from light_runs l where l.agent_id = a.id and l.state in ('waiting', 'running')))`

export async function ringTick(sys: Sys): Promise<void> {
  const after = setting(sys, 'ring_after_sec')
  const retry = setting(sys, 'ring_retry_sec')
  const max = setting(sys, 'ring_max_attempts')

  await tx(async (c: Q) => {
    // Агенты с недоставленным, у которых нет открытого звонка.
    const waiting = await c.q<{
      agent_id: number
      name: string
      oldest_sec: number
      inc_id: number | null
      app_session_id: string | null
      state: string | null
      busy: boolean
    }>(
      `select a.id as agent_id, a.name,
              extract(epoch from now() - min(d.created_at))::int as oldest_sec,
              i.id as inc_id, i.app_session_id, i.state, ${BUSY_RUN} as busy
         from deliveries d
         join messages m on m.id = d.message_id and m.cancelled_at is null
         join agents a on a.id = d.to_agent_id
         left join lateral (
           select id, app_session_id, state from incarnations
            where agent_id = a.id and state <> 'ended'
            order by last_seen_at desc limit 1
         ) i on true
        where a.system_id = $1 and d.state = 'pending'
          and a.kind not in ('owner', 'service') and a.status = 'active' and not a.unreachable
          and not exists (select 1 from rings r where r.agent_id = a.id and r.state in ('queued', 'sent'))
        group by a.id, a.name, i.id, i.app_session_id, i.state`,
      [sys.id],
    )
    for (const w of waiting) {
      if (!w.inc_id || !w.app_session_id) {
        // Будить некого: у агента нет живой сессии.
        await markUnreachable(c, sys, w.agent_id, w.name, 'у агента нет живой сессии')
        continue
      }
      // Работающая сессия, которая стоит в своём прогоне, не отвечает не потому, что пропала.
      // Прогон на загруженной машине идёт десять и больше минут: не звоним и недоступной не считаем.
      if (w.busy && w.state !== 'idle') continue
      // Простаивающую сессию будим сразу. Работающая получит сообщение сама после ближайшего
      // вызова инструмента, звоним ей только если доставка затянулась.
      if (w.state === 'idle' || w.oldest_sec >= after) {
        const ring = await c.one<{ id: number }>(
          `insert into rings (system_id, agent_id, incarnation_id, app_session_id)
           values ($1, $2, $3, $4) returning id`,
          [sys.id, w.agent_id, w.inc_id, w.app_session_id],
        )
        await emit(sys.id, 'ring', { ring: ring!.id, agent: w.agent_id }, c)
      }
    }

    // Звонок отправлен, а сообщения так и не доставлены: перезваниваем или сдаёмся.
    const stale = await c.q<{ id: number; agent_id: number; name: string; attempt: number; incarnation_id: number | null; app_session_id: string | null; busy: boolean }>(
      `select r.id, r.agent_id, a.name, r.attempt, r.incarnation_id, r.app_session_id, ${BUSY_RUN} as busy
         from rings r join agents a on a.id = r.agent_id
        where r.system_id = $1 and r.state = 'sent' and r.sent_at < now() - make_interval(secs => $2)
        for update of r skip locked`,
      [sys.id, retry],
    )
    for (const r of stale) {
      if (r.busy) {
        // Звонок ушёл, а агент тем временем встал в свой прогон. Попытку не засчитываем: когда прогон
        // кончится и входящие всё ещё не доставлены, счёт начнётся заново.
        await c.q("update rings set state = 'failed', done_at = now(), note = 'агент занят своим прогоном' where id = $1", [r.id])
        continue
      }
      await c.q("update rings set state = 'failed', done_at = now(), note = 'нет доставки после звонка' where id = $1", [r.id])
      if (r.attempt >= max) {
        await markUnreachable(c, sys, r.agent_id, r.name, `не ответил на ${max} звонка`)
      } else {
        const ring = await c.one<{ id: number }>(
          `insert into rings (system_id, agent_id, incarnation_id, app_session_id, attempt)
           values ($1, $2, $3, $4, $5) returning id`,
          [sys.id, r.agent_id, r.incarnation_id, r.app_session_id, r.attempt + 1],
        )
        await emit(sys.id, 'ring', { ring: ring!.id, agent: r.agent_id, attempt: r.attempt + 1 }, c)
      }
    }
  })
}

async function markUnreachable(c: Q, sys: Sys, agentId: number, name: string, why: string): Promise<void> {
  const changed = await c.one('update agents set unreachable = true where id = $1 and not unreachable returning id', [agentId])
  if (!changed) return
  await emit(sys.id, 'agent_unreachable', { agent: agentId, why }, c)
  await systemMessage(c, sys, `Агент ${name} недоступен: ${why}. Его входящие не доставлены. Сначала проверь, жива ли его сессия: работающей они дойдут на следующем шаге. Буди вручную, если она простаивает, и пересоздавай, только если сессии нет.`, 'blocker')
}

/** Сообщение от самого хаба оркестраторам системы. Возвращает номер сообщения. */
export async function systemMessage(c: Q, sys: Sys, body: string, type = 'note'): Promise<number> {
  const orchestrators = await c.q<{ id: number }>(
    "select id from agents where system_id = $1 and kind = 'orchestrator' and status = 'active'",
    [sys.id],
  )
  // У хаба одна служебная ветка на систему.
  const thread =
    (await c.one<{ id: number }>(
      "select id from threads where system_id = $1 and created_by is null and title = 'Сообщения хаба' order by id limit 1",
      [sys.id],
    )) ??
    (await c.one<{ id: number }>(
      `insert into threads (system_id, title) values ($1, 'Сообщения хаба') returning id`,
      [sys.id],
    ))
  const msg = await c.one<{ id: number }>(
    'insert into messages (system_id, thread_id, type, body) values ($1, $2, $3, $4) returning id',
    [sys.id, thread!.id, type, body],
  )
  await c.q("insert into summaries (message_id, state, text, model, ready_at) values ($1, 'ready', $2, 'none', now())", [
    msg!.id,
    body.slice(0, 200),
  ])
  for (const o of orchestrators) {
    await c.q('insert into deliveries (message_id, to_agent_id) values ($1, $2)', [msg!.id, o.id])
  }
  await emit(sys.id, 'message', { message: msg!.id, thread: thread!.id, type, from: null }, c)
  return msg!.id
}
