import { randomBytes } from 'node:crypto'
import { q, one, tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Agent, type Sys, HubError, NEEDS_ANSWER, need, sha256 } from './core'
import { roster } from './agents'
import * as assumptions from './assumptions'
import { buildBoard } from './board'
import { decide, decisionList, rollback, undo } from './decisions'
import { ringTick } from './delivery'
import { queue } from './heavy'
import { checkOwnerSettings } from './launch'
import { post, type SendInput } from './messages'
import { flagSummary } from './service'
import { taskList } from './tasks'

// Всё, что делает владелец из дашборда.

export async function systemBySlug(slug: string): Promise<Sys> {
  const sys = await one<Sys>('select id, slug, name, settings, charter from systems where slug = $1', [slug])
  if (!sys) throw new HubError(404, `Нет системы «${slug}».`)
  return sys
}

async function ownerAgent(sys: Sys): Promise<Agent> {
  const a = await one<Agent>("select * from agents where system_id = $1 and kind = 'owner' order by id limit 1", [sys.id])
  if (!a) throw new HubError(500, 'У системы нет записи владельца.')
  return a
}

export async function systems() {
  return q(
    `select s.slug, s.name, s.created_at,
            (select count(*) from agents a where a.system_id = s.id and a.status = 'active' and a.kind <> 'owner') as agents,
            (select count(*) from incarnations i where i.system_id = s.id and i.state = 'working' and i.agent_id is not null) as working,
            (select count(*) from decisions d where d.system_id = s.id and d.status in ('open', 'provisional')) as decisions,
            (select count(*) from tasks t where t.system_id = s.id and t.status = 'BLOCKED') as blocked
       from systems s order by s.id`,
  )
}

/** Новая система. Ключ показывается один раз: в базе остаётся только его хеш. */
export async function createSystem(body: any) {
  const slug = need(body?.slug, 'короткое имя системы (slug)').toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw new HubError(400, 'Короткое имя: латиница, цифры и дефис, от 2 знаков.')
  const name = need(body?.name, 'название системы')
  const token = `hub_${randomBytes(24).toString('hex')}`
  return tx(async (c) => {
    if (await c.one('select 1 from systems where slug = $1', [slug])) throw new HubError(409, `Система «${slug}» уже есть.`)
    const sys = await c.one<{ id: number }>('insert into systems (slug, name, token_hash) values ($1, $2, $3) returning id', [
      slug,
      name,
      sha256(token),
    ])
    await c.q("insert into agents (system_id, name, role, kind) values ($1, $2, 'владелец продукта', 'owner')", [
      sys!.id,
      String(body?.owner_name ?? 'Владелец'),
    ])
    await emit(sys!.id, 'system_created', { slug }, c)
    return { slug, name, token }
  })
}

export async function rotateToken(slug: string) {
  const sys = await systemBySlug(slug)
  const token = `hub_${randomBytes(24).toString('hex')}`
  await q('update systems set token_hash = $2 where id = $1', [sys.id, sha256(token)])
  return { slug, token }
}

/** Удаление системы со всей её историей. Требует повторить короткое имя: действие необратимо. */
export async function deleteSystem(slug: string, body: any) {
  const sys = await systemBySlug(slug)
  if (body?.confirm !== sys.slug) throw new HubError(400, `Удаление необратимо. Подтверди, передав confirm: "${sys.slug}".`)
  // Удаляем по слоям: записи ссылаются на агентов, поэтому агенты уходят последними.
  await tx(async (c) => {
    for (const table of ['assumptions', 'decisions', 'tasks', 'threads', 'heavy_runs', 'rings', 'incarnations', 'usage_reports']) {
      await c.q(`delete from ${table} where system_id = $1`, [sys.id])
    }
    await c.q('update agents set parent_id = null where system_id = $1', [sys.id])
    await c.q('delete from systems where id = $1', [sys.id])
  })
  return { deleted: sys.slug }
}

export async function updateSettings(slug: string, body: any) {
  const sys = await systemBySlug(slug)
  const patch = body?.settings
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HubError(400, 'Нужен объект settings.')
  checkOwnerSettings(patch)
  const row = await one<{ settings: any }>('update systems set settings = settings || $2::jsonb where id = $1 returning settings', [
    sys.id,
    JSON.stringify(patch),
  ])
  return row
}

/** Состояние системы одним запросом: всё, что нужно главному экрану и экрану очередей. */
export async function overview(slug: string) {
  const sys = await systemBySlug(slug)
  const [agents, subagents, waits, blocked, unreleased, decisions, heavy, service, unnamed] = await Promise.all([
    roster(sys.id),
    q(
      `select r.id, r.incarnation_id, i.agent_id, r.agent_type, r.description, r.started_at, r.ended_at, t.key as task,
              coalesce((select json_agg(distinct s.skill) from skill_loads s where s.subagent_run_id = r.id), '[]') as skills
         from subagent_runs r join incarnations i on i.id = r.incarnation_id left join tasks t on t.id = r.task_id
        where i.system_id = $1 and (r.ended_at is null or r.started_at > now() - interval '6 hours')
        order by r.id desc limit 200`,
      [sys.id],
    ),
    // Кто кого ждёт: неотвеченные вопросы, «Мешает» и возражения.
    q(
      `select m.id, m.type, m.created_at, m.thread_id, f.name as from_name,
              left(regexp_replace(m.body, '\\s+', ' ', 'g'), 160) as brief,
              coalesce(json_agg(json_build_object('name', a.name, 'kind', a.kind, 'state', d.state)), '[]') as to
         from messages m
         join deliveries d on d.message_id = m.id
         join agents a on a.id = d.to_agent_id
         left join agents f on f.id = m.from_agent_id
        where m.system_id = $1 and m.type = any($2) and m.answered_at is null and m.cancelled_at is null
        group by m.id, f.name order by m.id`,
      [sys.id, NEEDS_ANSWER],
    ),
    taskList(sys.id, 'BLOCKED'),
    q(
      `select t.key, t.title, t.accepted_at, o.name as owner from tasks t left join agents o on o.id = t.owner_id
        where t.system_id = $1 and t.status = 'ACCEPTED' and t.released_at is null order by t.accepted_at`,
      [sys.id],
    ),
    decisionList(sys.id),
    queue(),
    q('select kind, at from service_polls where system_id = $1', [sys.id]),
    one<{ n: number }>(
      "select count(*)::int as n from incarnations where system_id = $1 and agent_id is null and state = 'working' and last_seen_at > now() - interval '10 minutes'",
      [sys.id],
    ),
  ])
  return {
    system: { slug: sys.slug, name: sys.name, charter: sys.charter, settings: sys.settings },
    agents,
    subagents,
    waits,
    blocked,
    unreleased,
    decisions: (decisions as any[]).filter((d) => d.status === 'open' || d.status === 'provisional'),
    heavy,
    service,
    unnamed_sessions: unnamed?.n ?? 0,
  }
}

/** Лента: сообщения с выжимками, новые сверху. Оригинал отдаётся всегда, раскрывает его интерфейс. */
export async function feed(slug: string, query: Record<string, string>) {
  const sys = await systemBySlug(slug)
  const limit = Math.min(Number(query.limit ?? 50) || 50, 200)
  return q(
    `select m.id, m.type, m.body, m.created_at, m.reply_to, m.cancelled_at, m.answered_at,
            f.name as from_name, f.kind as from_kind,
            t.id as thread, t.title as thread_title, k.key as task,
            s.state as summary_state, s.text as summary,
            coalesce((select json_agg(json_build_object('name', a.name, 'state', d.state, 'via', d.via))
                        from deliveries d join agents a on a.id = d.to_agent_id where d.message_id = m.id), '[]') as to
       from messages m
       join threads t on t.id = m.thread_id
       left join agents f on f.id = m.from_agent_id
       left join tasks k on k.id = t.task_id
       left join summaries s on s.message_id = m.id
      where m.system_id = $1
        and ($2::bigint is null or m.id < $2)
        and ($3::int is null or m.thread_id = $3)
      order by m.id desc limit $4`,
    [sys.id, query.before ? Number(query.before) : null, query.thread ? Number(query.thread) : null, limit],
  )
}

/** Владелец пишет в чат агентов как обычный участник. */
export async function say(slug: string, body: SendInput) {
  const sys = await systemBySlug(slug)
  const owner = await ownerAgent(sys)
  const result = await post(sys, owner, null, body ?? {})
  await ringTick(sys).catch(() => {})
  return result
}

export async function tasks(slug: string, query: Record<string, string>) {
  return taskList((await systemBySlug(slug)).id, query.status)
}

export async function decisions(slug: string, query: Record<string, string>) {
  return decisionList((await systemBySlug(slug)).id, query.status)
}

export async function decideAs(slug: string, key: string, action: 'approve' | 'return', body: any) {
  const sys = await systemBySlug(slug)
  const result = await decide(sys, (await ownerAgent(sys)).id, key, action, body)
  await ringTick(sys).catch(() => {})
  return result
}

/** Отмена ответа владельца. Что получится, зависит от того, где ответ: см. decisions.undo. */
export async function undoDecision(slug: string, key: string) {
  const sys = await systemBySlug(slug)
  const result = await undo(sys, key)
  await ringTick(sys).catch(() => {})
  return result
}

/** Просьба откатить выполненное обратимое действие: уходит оркестраторам срочным сообщением. */
export async function rollbackDecision(slug: string, key: string) {
  const sys = await systemBySlug(slug)
  const result = await rollback(sys, key)
  await ringTick(sys).catch(() => {})
  return result
}

export async function reviewAssumptions(slug: string, body: any) {
  const sys = await systemBySlug(slug)
  const result = await assumptions.review(sys, body)
  await ringTick(sys).catch(() => {})
  return result
}

/** Вернуть разобранные допущения в разбор: см. assumptions.undoReview. */
export async function undoAssumptions(slug: string, body: any) {
  const sys = await systemBySlug(slug)
  const result = await assumptions.undoReview(sys, body)
  await ringTick(sys).catch(() => {})
  return result
}

export async function flag(slug: string, messageId: number, body: any) {
  return flagSummary((await systemBySlug(slug)).id, messageId, body?.reason)
}

/** Доска: всё, что показывает дашборд, по всем системам сразу. */
export async function board() {
  return buildBoard()
}

/** «Что я пропустил?» по одной системе: события с последнего просмотра, сгруппированные по смыслу. */
export async function missed(slug: string) {
  const sys = await systemBySlug(slug)
  // Отметка просмотра одна на все системы.
  const mark = await one<{ last_event_id: number; at: Date }>('select last_event_id, at from owner_seen')
  const since = mark?.last_event_id ?? 0
  const [counts, tasksChanged, decided, unreachable, last] = await Promise.all([
    q<{ kind: string; n: number }>('select kind, count(*)::int as n from events where system_id = $1 and id > $2 group by kind', [sys.id, since]),
    q(
      `select distinct on (e.ref->>'key') e.ref->>'key' as key, e.ref->>'status' as status, e.ref->>'from' as was, e.at
         from events e where e.system_id = $1 and e.id > $2 and e.kind = 'task' and e.ref ? 'from'
        order by e.ref->>'key', e.id desc`,
      [sys.id, since],
    ),
    q("select ref->>'key' as key, ref->>'status' as status, at from events where system_id = $1 and id > $2 and kind = 'decision' order by id", [sys.id, since]),
    q(
      `select a.name, e.ref->>'why' as why, e.at from events e join agents a on a.id = (e.ref->>'agent')::int
        where e.system_id = $1 and e.id > $2 and e.kind = 'agent_unreachable' order by e.id`,
      [sys.id, since],
    ),
    one<{ id: number }>('select coalesce(max(id), 0) as id from events where system_id = $1', [sys.id]),
  ])
  const by = Object.fromEntries(counts.map((c) => [c.kind, c.n]))
  return {
    since: mark?.at ?? null,
    last_event_id: last!.id,
    messages: by.message ?? 0,
    releases: by.release ?? 0,
    compactions: by.compaction ?? 0,
    tasks: tasksChanged,
    decisions: decided,
    unreachable,
  }
}

/** Владелец отметил «всё видел». Отметка одна на все системы: last_event_id берётся с доски. */
export async function seen(body: any) {
  const last = Number(body?.last_event_id)
  if (!Number.isInteger(last) || last < 0) throw new HubError(400, 'Нужен last_event_id: возьми поле lastEventId с доски.')
  // Необязательное at — когда владелец на самом деле смотрел. Нужно, чтобы вернуть отметку на прежнее место.
  let at: Date | null = null
  if (body?.at) {
    at = new Date(String(body.at))
    if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + 60_000) {
      throw new HubError(400, 'Поле at — время просмотра в формате ISO 8601, не из будущего. Без него отметка ставится на сейчас.')
    }
  }
  const before = await one<{ last_event_id: number; at: Date }>('select last_event_id, at from owner_seen')
  const row = await one<{ at: Date }>(
    `insert into owner_seen (id, last_event_id, at) values (true, $1, coalesce($2::timestamptz, now()))
     on conflict (id) do update set last_event_id = excluded.last_event_id, at = excluded.at returning at`,
    [last, at],
  )
  await emit(null, 'seen', { last_event_id: last })
  // previous и previous_at — где отметка стояла до этого: по ним её можно вернуть.
  return { ok: true, seenAt: row!.at, previous: before?.last_event_id ?? 0, previous_at: before?.at ?? null }
}
