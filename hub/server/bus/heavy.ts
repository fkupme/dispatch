import { q, one, tx } from '../utils/db'
import { emit, waitEvent } from '../utils/events'
import { type Ctx, HubError, incarnationOf, need, requireAgent, setting } from './core'

// Слот тяжёлого прогона привязан к машине: команды разных систем на одном компьютере
// стоят в одной очереди.
const slots = (lane: Lane) => (lane === 'light' ? 1 : Math.max(1, Number(process.env.HUB_HEAVY_SLOTS ?? 1) || 1))

/**
 * Очередей две, устроены они одинаково. heavy — тяжёлые прогоны, их видит владелец на доске.
 * light — короткие проверки со своим слотом: тяжёлых не ждут и на доску не попадают.
 */
type Lane = 'heavy' | 'light'
const TABLE: Record<Lane, string> = { heavy: 'heavy_runs', light: 'light_runs' }

/** Предел времени прогона. Лёгкому его можно только сократить: иначе тяжёлая команда пройдёт мимо очереди. */
function maxMinutes(ctx: Ctx, lane: Lane): number {
  const asked = Number(ctx.body?.max_minutes)
  if (lane === 'heavy') return Math.min(asked || setting(ctx.sys, 'heavy_max_minutes'), 240)
  const limit = setting(ctx.sys, 'light_max_minutes')
  return asked > 0 ? Math.min(asked, limit) : limit
}

/** Постановка в очередь. Саму команду выполняет клиент на машине агента. */
export async function enqueue(ctx: Ctx, lane: Lane = 'heavy') {
  const b = ctx.body ?? {}
  const host = need(b.host ?? ctx.host, 'имя машины')
  const first = lane === 'heavy' && b.first === true
  if (first) {
    const { agent } = await requireAgent(ctx)
    if (agent.kind !== 'orchestrator') {
      throw new HubError(403, 'Поставить прогон первым в очереди может только оркестратор: он видит, чья работа важнее. Запусти без --first или попроси оркестратора.')
    }
  }
  const inc = await incarnationOf(ctx)
  const id = await tx(async (c) => {
    let place = 0
    if (first) {
      // Два прогона с --first не должны получить одно место.
      await c.q('select pg_advisory_xact_lock(hashtext($1))', [`${lane}:${host}`])
      const min = await c.one<{ place: number }>(
        `select least(0, min(place)) - 1 as place from ${TABLE[lane]} where host = $1 and state = 'waiting'`,
        [host],
      )
      place = min!.place
    }
    const row = await c.one<{ id: number }>(
      `insert into ${TABLE[lane]} (system_id, host, agent_id, incarnation_id, label, command, max_minutes, place)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [
        ctx.sys.id,
        host,
        inc?.agent_id ?? null,
        inc?.id ?? null,
        String(b.label ?? '').slice(0, 120),
        String(b.command ?? '').slice(0, 500),
        maxMinutes(ctx, lane),
        place,
      ],
    )
    await emit(ctx.sys.id, lane, { run: row!.id, host, state: 'waiting' }, c)
    return row!.id
  })
  return { id, ahead: await ahead(id, lane) }
}

/** Сколько прогонов этой машины пройдёт раньше: идущие и те, чьё место в очереди ближе. */
async function ahead(id: number, lane: Lane): Promise<number> {
  const r = await one<{ n: number }>(
    `select count(*)::int as n from ${TABLE[lane]} h join ${TABLE[lane]} me on me.id = $1
      where h.host = me.host and h.id <> me.id
        and (h.state = 'running' or (h.state = 'waiting' and (h.place, h.id) < (me.place, me.id)))`,
    [id],
  )
  return r!.n
}

/** Долгий запрос: возвращает granted, когда подошла очередь, иначе просит спросить ещё раз. */
export async function wait(ctx: Ctx, lane: Lane = 'heavy') {
  const id = Number(ctx.params.id)
  const waitMs = Math.min(Number(ctx.query.wait ?? 25) || 25, 50) * 1000
  const deadline = Date.now() + waitMs
  for (;;) {
    const granted = await tx(async (c) => {
      const run = await c.one<{ id: number; host: string; state: string; max_minutes: number }>(
        `select id, host, state, max_minutes from ${TABLE[lane]} where id = $1 and system_id = $2 for update`,
        [id, ctx.sys.id],
      )
      if (!run) throw new HubError(404, `Нет прогона ${id}.`)
      if (run.state === 'running') return run
      if (run.state !== 'waiting') throw new HubError(409, `Прогон ${id} уже завершён: ${run.state}.`)
      // Блокировка по машине: два запроса не займут один слот одновременно.
      await c.q('select pg_advisory_xact_lock(hashtext($1))', [`${lane}:${run.host}`])
      const busy = await c.one<{ n: number }>(`select count(*)::int as n from ${TABLE[lane]} where host = $1 and state = 'running'`, [run.host])
      const first = await c.one<{ id: number }>(
        `select id from ${TABLE[lane]} where host = $1 and state = 'waiting' order by place, id limit 1`,
        [run.host],
      )
      if (busy!.n < slots(lane) && first?.id === run.id) {
        await c.q(`update ${TABLE[lane]} set state = 'running', started_at = now(), heartbeat_at = now() where id = $1`, [id])
        await emit(ctx.sys.id, lane, { run: id, host: run.host, state: 'running' }, c)
        return run
      }
      // Ждём своей очереди: отмечаем, что клиент жив, иначе его место снимут.
      await c.q(`update ${TABLE[lane]} set heartbeat_at = now() where id = $1`, [id])
      return null
    })
    if (granted) {
      // Свободное место проверяет клиент: рабочая папка лежит на машине агента, хаб её не видит.
      const min_free_gb = lane === 'heavy' ? setting(ctx.sys, 'heavy_min_free_gb') : null
      return { granted: true, max_minutes: granted.max_minutes, min_free_gb }
    }
    const left = deadline - Date.now()
    if (left <= 0) return { granted: false, ahead: await ahead(id, lane) }
    await waitEvent((e) => e.kind === lane, Math.min(left, 5000))
  }
}

export async function beat(ctx: Ctx, lane: Lane = 'heavy') {
  await q(`update ${TABLE[lane]} set heartbeat_at = now() where id = $1 and system_id = $2 and state = 'running'`, [
    Number(ctx.params.id),
    ctx.sys.id,
  ])
  return { ok: true }
}

export async function finish(ctx: Ctx, lane: Lane = 'heavy') {
  const b = ctx.body ?? {}
  const state = ['done', 'failed', 'timeout', 'cancelled'].includes(b.state) ? b.state : 'failed'
  // Итог одной фразой: «прошло 212 из 215». Его пишет сам прогон, клиент только передаёт.
  const note = typeof b.note === 'string' ? b.note.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  const row = await one<{ host: string }>(
    `update ${TABLE[lane]} set state = $3, exit_code = $4, finished_at = now(), note = nullif($5, '')
      where id = $1 and system_id = $2 and state in ('waiting', 'running') returning host`,
    [Number(ctx.params.id), ctx.sys.id, state, Number.isInteger(b.exit_code) ? b.exit_code : null, note],
  )
  if (row) await emit(ctx.sys.id, lane, { run: Number(ctx.params.id), host: row.host, state })
  return { ok: true }
}

/** Клиент пропал, не сообщив о завершении: освобождаем его место. */
export async function reapLost(): Promise<void> {
  for (const lane of ['heavy', 'light'] as const) {
    const lost = await q<{ id: number; system_id: number; host: string }>(
      `update ${TABLE[lane]} set state = 'lost', finished_at = now()
        where (state = 'running' and heartbeat_at < now() - interval '90 seconds')
           or (state = 'waiting' and coalesce(heartbeat_at, queued_at) < now() - interval '120 seconds')
        returning id, system_id, host`,
    )
    for (const l of lost) await emit(l.system_id, lane, { run: l.id, host: l.host, state: 'lost' })
  }
}

/** Прогоны машины: идущий, ожидающие в порядке очереди, затем недавно завершённые. */
export async function queue(host?: string, lane: Lane = 'heavy') {
  return q(
    `select h.id, h.host, h.label, h.command, h.state, h.max_minutes, h.queued_at, h.started_at, h.finished_at, h.exit_code, h.note,
            s.slug as system, a.name as agent
       from ${TABLE[lane]} h join systems s on s.id = h.system_id left join agents a on a.id = h.agent_id
      where ($1::text is null or h.host = $1)
        and (h.state in ('waiting', 'running') or h.finished_at > now() - interval '2 hours')
      order by h.state = 'running' desc, h.state = 'waiting' desc,
               case when h.state = 'waiting' then h.place end, case when h.state = 'waiting' then h.id end, h.id desc
      limit 40`,
    [host ?? null],
  )
}

export async function list(ctx: Ctx, lane: Lane = 'heavy') {
  return queue(ctx.query.host ?? ctx.host ?? undefined, lane)
}
