import { type QualityDay, type QualityReport, gradeDay } from '#shared/quality'
import { q, one } from '../utils/db'
import { systemBySlug } from './owner'

// Показатели качества работы системы по дням. Определения и пороги: shared/quality.ts.
// Сырьё дня берётся несколькими запросами, всё остальное считается здесь, в миллисекундах.

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const DAYS_DEFAULT = 14
const DAYS_MAX = 60
/** Сколько живёт расчёт дня, который ещё идёт. */
const TODAY_TTL = 60_000
/** Прошедший день пересчитываем раз в час: ответ на вчерашний вопрос или запоздалая отметка выпуска меняют его показатели. */
const PAST_TTL = 60 * 60_000
const CACHE_MAX = 2000
/** Насколько свежей должна быть контрольная точка перед сжатием. */
const CHECKPOINT_FRESH = 10 * MIN
/** Вопрос моложе этого ещё не считается оставшимся без ответа. */
const ANSWER_GRACE = 30 * MIN

type Span = [number, number]
type Value = { value: number | null; note?: string }

// ---------- интервалы ----------

const total = (spans: Span[]): number => spans.reduce((sum, [a, b]) => sum + b - a, 0)

const clip = (spans: Span[], from: number, to: number): Span[] =>
  spans.map(([a, b]): Span => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b > a)

function union(spans: Span[]): Span[] {
  const out: Span[] = []
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}

/** Пересечение двух наборов, каждый уже объединён. */
function intersect(x: Span[], y: Span[]): Span[] {
  const out: Span[] = []
  for (let i = 0, j = 0; i < x.length && j < y.length; ) {
    const a = Math.max(x[i]![0], y[j]![0])
    const b = Math.min(x[i]![1], y[j]![1])
    if (b > a) out.push([a, b])
    if (x[i]![1] < y[j]![1]) i++
    else j++
  }
  return out
}

// ---------- числа ----------

const round = (v: number, digits = 0): number => Math.round(v * 10 ** digits) / 10 ** digits
/** Частное; null, если делить не на что. */
const ratio = (a: number, b: number, digits = 0): number | null => (b > 0 ? round(a / b, digits) : null)
const percent = (a: number, b: number): number | null => (b > 0 ? round((100 * a) / b) : null)

function median(xs: number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.ceil((p / 100) * s.length) - 1]!
}

const scaled = (v: number | null, unit: number, digits = 0): number | null => (v === null ? null : round(v / unit, digits))
const ms = (d: Date | null): number | null => (d ? d.getTime() : null)

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

// ---------- запрос ----------

interface DayRow {
  day: string
  from: Date
  to: Date
}

const cache = new Map<string, { at: number; day: QualityDay }>()

/** Целое из строки запроса в заданных границах. */
function intParam(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = raw?.trim() ? Number(raw) : Number.NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback
}

/** Показатели качества работы системы по дням, новые сверху. Дни нарезаны по часам владельца. */
export async function report(slug: string, query: Record<string, string>): Promise<QualityReport> {
  const sys = await systemBySlug(slug)
  const tz = intParam(query.tz, 0, -720, 840)
  const limit = intParam(query.days, DAYS_DEFAULT, 1, DAYS_MAX)
  const rows = await q<DayRow>(
    `select to_char((at at time zone 'UTC') + make_interval(mins => $2), 'YYYY-MM-DD') as day, min(at) as "from", max(at) as "to"
       from events where system_id = $1 group by 1 order by 1 desc limit $3`,
    [sys.id, tz, limit],
  )
  const today = new Date(Date.now() + tz * MIN).toISOString().slice(0, 10)
  const days: QualityDay[] = []
  // По одному: каждый день и так занимает весь пул соединений.
  for (const row of rows) {
    const partial = row.day === today
    // День только начался: по получасу событий доли и частоты ничего не значат. Единственный день показываем как есть.
    if (partial && rows.length > 1 && new Date(row.to).getTime() - new Date(row.from).getTime() < 30 * MIN) continue
    const key = `${sys.id}:${row.day}:${tz}`
    const hit = cache.get(key)
    // Расчёт, сделанный, пока день шёл, после полуночи не годится.
    if (hit && hit.day.partial === partial && Date.now() - hit.at < (partial ? TODAY_TTL : PAST_TTL)) {
      days.push(hit.day)
      continue
    }
    const day = await countDay(sys.id, row, tz, partial)
    if (cache.size >= CACHE_MAX) cache.clear()
    cache.set(key, { at: Date.now(), day })
    days.push(day)
  }
  return { system: sys.slug, tz, days }
}

// ---------- расчёт дня ----------

async function loadDay(systemId: number, start: Date, end: Date) {
  const day = [systemId, start, end]
  const runs = (table: 'heavy_runs' | 'light_runs') =>
    q<{ agent_id: number | null; state: string; queued_at: Date; started_at: Date | null; finished_at: Date | null }>(
      `select agent_id, state, queued_at, started_at, finished_at from ${table}
        where system_id = $1 and queued_at < $3 and (finished_at is null or finished_at >= $2)`,
      day,
    )
  const [events, before, agents, incarnations, tasks, taskPast, prompts, checks, checkpoints, messages, deliveries, decisions, waits, usage, heavy, light] =
    await Promise.all([
      q<{ kind: string; agent: number | null; inc: number | null; state: string | null; task: number | null; status: string | null; at: Date }>(
        `select kind, (ref->>'agent')::int as agent, (ref->>'incarnation')::int as inc, ref->>'state' as state,
                case when kind = 'task' then (ref->>'task')::int end as task, ref->>'status' as status, at
           from events
          where system_id = $1 and at >= $2 and at < $3 and kind in ('agent_state', 'task', 'compaction', 'release', 'owner_prompt')
          order by at, id`,
        day,
      ),
      // Кто вошёл в день работающим.
      q<{ inc: number; agent: number | null; state: string }>(
        `select distinct on (ref->>'incarnation') (ref->>'incarnation')::int as inc, (ref->>'agent')::int as agent, ref->>'state' as state
           from events where system_id = $1 and at < $2 and kind = 'agent_state' and ref->>'incarnation' is not null
          order by ref->>'incarnation', at desc, id desc`,
        [systemId, start],
      ),
      q<{ id: number; kind: string }>(
        "select id, kind from agents where system_id = $1 and kind in ('orchestrator', 'lead', 'executor')",
        [systemId],
      ),
      q<{ id: number; agent_id: number | null; started_at: Date; ended_at: Date | null; context_base: number | null }>(
        'select id, agent_id, started_at, ended_at, context_base from incarnations where system_id = $1 order by started_at, id',
        [systemId],
      ),
      q<{ id: number; status: string; owner_id: number | null; created_at: Date; accepted_at: Date | null; released_at: Date | null }>(
        'select id, status, owner_id, created_at, accepted_at, released_at from tasks where system_id = $1',
        [systemId],
      ),
      // Прошлое задач: состояние на начало дня и первый переход в работу за любой день.
      q<{ task: number; status: string | null; running_at: Date | null }>(
        `select (ref->>'task')::int as task, min(at) filter (where ref->>'status' = 'RUNNING') as running_at,
                (array_agg(ref->>'status' order by at desc, id desc) filter (where at < $2))[1] as status
           from events
          where system_id = $1 and at < $3 and kind = 'task' and ref->>'task' is not null and ref->>'status' is not null
          group by 1`,
        day,
      ),
      one<{ any: boolean }>("select exists (select 1 from events where system_id = $1 and kind = 'owner_prompt' and at < $2) as any", [systemId, end]),
      q<{ task_id: number; independent: boolean; state: string; evidence: string | null; checked_at: Date | null }>(
        `select c.task_id, c.independent, c.state, c.evidence, c.checked_at
           from task_checks c join tasks t on t.id = c.task_id where t.system_id = $1`,
        [systemId],
      ),
      q<{ agent_id: number; task_id: number | null; created_at: Date }>(
        'select agent_id, task_id, created_at from checkpoints where system_id = $1 and created_at >= $2 and created_at < $3',
        [systemId, new Date(start.getTime() - CHECKPOINT_FRESH), end],
      ),
      q<{ from_agent_id: number | null; type: string; created_at: Date; answered_at: Date | null }>(
        'select from_agent_id, type, created_at, answered_at from messages where system_id = $1 and created_at >= $2 and created_at < $3',
        day,
      ),
      q<{ from_agent_id: number | null; created_at: Date; delivered_at: Date }>(
        `select m.from_agent_id, m.created_at, d.delivered_at from deliveries d join messages m on m.id = d.message_id
          where m.system_id = $1 and m.created_at >= $2 and m.created_at < $3 and d.delivered_at is not null`,
        day,
      ),
      // Отозванные и временные карточки не в счёт: по первым владелец не отвечал, по вторым команда работает.
      q<{ created_at: Date; decided_at: Date | null; status: string }>(
        `select created_at, decided_at, status from decisions
          where system_id = $1 and created_at < $3 and (decided_at is null or decided_at >= $2) and status in ('open', 'approved', 'returned')`,
        day,
      ),
      q<{ started_at: Date; ended_at: Date | null }>(
        'select started_at, ended_at from owner_waits where system_id = $1 and started_at < $3 and (ended_at is null or ended_at >= $2)',
        day,
      ),
      // Отчёты дня и последний перед ним.
      q<{ weekly_percent: number; at: Date }>(
        `select weekly_percent, at from usage_reports
          where system_id = $1 and at < $3
            and at >= coalesce((select max(at) from usage_reports where system_id = $1 and at < $2), $2)
          order by at, id`,
        day,
      ),
      runs('heavy_runs'),
      runs('light_runs'),
    ])
  return { events, before, agents, incarnations, tasks, taskPast, prompts, checks, checkpoints, messages, deliveries, decisions, waits, usage, heavy, light }
}

async function countDay(systemId: number, row: DayRow, tz: number, partial: boolean): Promise<QualityDay> {
  const start = Date.parse(`${row.day}T00:00:00Z`) - tz * MIN
  const end = start + DAY
  const from = row.from.getTime()
  const to = row.to.getTime()
  const length = to - from
  const raw = await loadDay(systemId, new Date(start), new Date(end))
  const inDay = (d: Date | null): boolean => d !== null && d.getTime() >= start && d.getTime() < end
  // Пока шли запросы, день мог продолжиться: всё, что после окна, достанется следующему расчёту.
  const events = raw.events.filter((e) => e.at.getTime() <= to)

  const kinds = new Map(raw.agents.map((a) => [a.id, a.kind]))
  const incs = new Map(raw.incarnations.map((i) => [i.id, i]))
  // До вступления в команду событие приходит без агента: его знает запись воплощения.
  const agentOf = (e: { agent: number | null; inc: number | null }): number | null => {
    const id = e.agent ?? (e.inc === null ? null : (incs.get(e.inc)?.agent_id ?? null))
    return id !== null && kinds.has(id) ? id : null
  }
  const byTeam = (id: number | null): boolean => id !== null && kinds.has(id)

  // ---------- работа агентов ----------
  const open = new Map<number, { agent: number; at: number }>()
  const rawWork = new Map<number, Span[]>()
  const since = new Map<number, number>()
  let orchTurns = 0
  // Заменённая сессия события ended не присылает: её конец знает только запись воплощения.
  const closedAt = (inc: number): number => ms(incs.get(inc)?.ended_at ?? null) ?? Number.POSITIVE_INFINITY
  const close = (inc: number, at: number): void => {
    const o = open.get(inc)
    if (!o) return
    open.delete(inc)
    push(rawWork, o.agent, [o.at, Math.max(o.at, Math.min(at, closedAt(inc)))])
  }
  for (const b of raw.before) {
    const agent = agentOf(b)
    if (agent === null || b.state !== 'working' || closedAt(b.inc) <= from) continue
    open.set(b.inc, { agent, at: from })
    since.set(agent, from)
  }
  for (const e of events) {
    if (e.kind !== 'agent_state' || e.inc === null) continue
    const agent = agentOf(e)
    if (agent === null) continue
    const at = e.at.getTime()
    if (!since.has(agent)) since.set(agent, at)
    if (e.state !== 'working') close(e.inc, at)
    else {
      if (kinds.get(agent) === 'orchestrator') orchTurns++
      if (!open.has(e.inc)) open.set(e.inc, { agent, at })
    }
  }
  for (const inc of [...open.keys()]) close(inc, to)

  const work = new Map([...rawWork].map(([agent, spans]) => [agent, union(clip(spans, from, to))]))
  const agents = work.size
  const allWork = [...work.values()].flat()
  const worked = total(allWork)
  const present = [...since.values()].reduce((sum, at) => sum + to - at, 0)

  const busy = new Map<number, Span[]>()
  for (const r of [...raw.heavy, ...raw.light]) {
    if (r.agent_id === null) continue
    push(busy, r.agent_id, [r.queued_at.getTime(), ms(r.started_at) ?? ms(r.finished_at) ?? to])
    if (r.started_at) push(busy, r.agent_id, [r.started_at.getTime(), ms(r.finished_at) ?? to])
  }
  let queued = 0
  for (const [agent, spans] of work) queued += total(intersect(spans, union(clip(busy.get(agent) ?? [], from, to))))

  const ownerWait = union(
    clip(
      [
        ...raw.waits.map((w): Span => [w.started_at.getTime(), ms(w.ended_at) ?? to]),
        ...raw.decisions.map((d): Span => [d.created_at.getTime(), ms(d.decided_at) ?? to]),
      ],
      from,
      to,
    ),
  )
  const nobody = length - total(union([...allWork, ...ownerWait]))

  const hours = Array.from({ length: 24 }, (_, h): number | null => {
    const a = Math.max(from, start + h * HOUR)
    const b = Math.min(to, start + (h + 1) * HOUR)
    return b > a ? round(total(clip(allWork, a, b)) / (b - a), 2) : null
  })

  // ---------- задачи ----------
  const past = new Map(raw.taskPast.map((t) => [t.task, t]))
  const status = new Map(raw.taskPast.map((t) => [t.task, t.status]))
  let returned = 0
  let reopened = 0
  let releases = 0
  let ownerPrompts = 0
  const compactions: Array<{ agent: number; at: number }> = []
  for (const e of events) {
    if (e.kind === 'release') releases++
    else if (e.kind === 'owner_prompt') ownerPrompts++
    else if (e.kind === 'compaction') {
      const agent = agentOf(e)
      if (agent !== null) compactions.push({ agent, at: e.at.getTime() })
    } else if (e.kind === 'task' && e.task !== null && e.status !== null) {
      const prev = status.get(e.task)
      if (prev === 'REVIEW' && e.status === 'RUNNING') returned++
      if (prev === 'ACCEPTED' && e.status !== 'ACCEPTED') reopened++
      status.set(e.task, e.status)
    }
  }
  const accepted = raw.tasks.filter((t) => inDay(t.accepted_at))
  const released = raw.tasks.filter((t) => inDay(t.released_at)).length
  const current = raw.tasks.filter(
    (t) => t.status !== 'STALE' && t.created_at.getTime() <= to && (!t.accepted_at || t.accepted_at.getTime() >= from),
  )
  /** Принято, а выпуск на конец дня не отмечен. */
  const unreleased = raw.tasks.filter(
    (t) => t.status === 'ACCEPTED' && t.accepted_at && t.accepted_at.getTime() <= to && (!t.released_at || t.released_at.getTime() > to),
  ).length
  const independent = new Set(raw.checks.filter((c) => c.independent).map((c) => c.task_id))
  const independentPassed = new Set(raw.checks.filter((c) => c.independent && c.state === 'passed').map((c) => c.task_id))
  const touched = new Set<number | null>([
    ...raw.checkpoints.filter((c) => inDay(c.created_at)).map((c) => c.task_id),
    ...raw.checks.filter((c) => inDay(c.checked_at)).map((c) => c.task_id),
  ])
  const passed = raw.checks.filter((c) => c.state === 'passed' && inDay(c.checked_at))

  // ---------- контекст ----------
  const started = raw.incarnations.filter((i) => byTeam(i.agent_id) && inDay(i.started_at))
  const firstInc = new Map<number, number>()
  for (const i of raw.incarnations) if (i.agent_id !== null && !firstInc.has(i.agent_id)) firstInc.set(i.agent_id, i.id)
  const replaced = started.filter((i) => firstInc.get(i.agent_id!) !== i.id).length
  const bases = started.map((i) => i.context_base).filter((v): v is number => v !== null)
  const covered = compactions.filter((c) =>
    raw.checkpoints.some((p) => p.agent_id === c.agent && p.created_at.getTime() <= c.at && p.created_at.getTime() >= c.at - CHECKPOINT_FRESH),
  ).length

  // ---------- связь ----------
  const messages = raw.messages.filter((m) => byTeam(m.from_agent_id))
  const questions = messages.filter((m) => m.type === 'question')
  const ripe = questions.filter((m) => m.created_at.getTime() < to - ANSWER_GRACE)
  const answers = questions.filter((m) => m.answered_at).map((m) => m.answered_at!.getTime() - m.created_at.getTime())
  const deliveryTimes = raw.deliveries.filter((d) => byTeam(d.from_agent_id)).map((d) => d.delivered_at.getTime() - d.created_at.getTime())
  const decisionTimes = raw.decisions.filter((d) => d.status !== 'open' && inDay(d.decided_at)).map((d) => d.decided_at!.getTime() - d.created_at.getTime())

  // ---------- цена ----------
  let limitPoints: number | null = null
  if (raw.usage.some((u) => inDay(u.at))) {
    limitPoints = 0
    for (let i = 1; i < raw.usage.length; i++) limitPoints += Math.max(0, raw.usage[i]!.weekly_percent - raw.usage[i - 1]!.weekly_percent)
  }
  const finished = raw.heavy.filter((r) => inDay(r.finished_at))
  const countState = (...states: string[]): number => finished.filter((r) => states.includes(r.state)).length
  const machine = [...raw.heavy, ...raw.light]
    .filter((r) => inDay(r.started_at) && r.finished_at)
    .reduce((sum, r) => sum + r.finished_at!.getTime() - r.started_at!.getTime(), 0)

  const values: Record<string, Value> = {
    released: { value: releases, note: released ? `задач: ${released}` : undefined },
    unreleased: { value: unreleased },
    accepted_per_agent: { value: ratio(accepted.length, agents, 2), note: `принято ${accepted.length}` },
    cycle_hours: {
      value: scaled(median(accepted.map((t) => t.accepted_at!.getTime() - (past.get(t.id)?.running_at ?? t.created_at).getTime())), HOUR, 1),
    },

    owner_prompts: { value: raw.prompts?.any ? ownerPrompts : null },
    orch_turns: { value: orchTurns },
    owner_wait_min: { value: round(total(ownerWait) / MIN) },
    decision_answer_min: { value: scaled(median(decisionTimes), MIN) },

    working_share: { value: percent(worked, present) },
    queue_share: { value: percent(queued, worked) },
    nobody_share: { value: percent(nobody, length) },
    avg_working: { value: ratio(worked, length, 1), note: `из ${agents} агентов` },

    with_owner: { value: percent(current.filter((t) => t.owner_id !== null).length, current.length) },
    with_independent: { value: percent(current.filter((t) => independent.has(t.id)).length, current.length) },
    returns: { value: percent(returned, accepted.length) },
    board_lag: { value: current.filter((t) => (status.get(t.id) ?? t.status) === 'PENDING' && touched.has(t.id)).length },
    added: { value: raw.tasks.filter((t) => inDay(t.created_at)).length, note: `открыто ${current.length}` },

    base_tokens: { value: scaled(median(bases), 1000) },
    compactions_per_hour: { value: worked >= HOUR / 2 ? round(compactions.length / (worked / HOUR), 2) : null },
    checkpoint_before: { value: percent(covered, compactions.length) },
    replacements: { value: ratio(replaced * 10, agents, 1) },

    orch_share: { value: percent(messages.filter((m) => kinds.get(m.from_agent_id!) === 'orchestrator').length, messages.length) },
    answer_min: { value: scaled(median(answers), MIN) },
    unanswered: { value: percent(ripe.filter((m) => !m.answered_at).length, ripe.length) },
    delivery_p90: { value: scaled(percentile(deliveryTimes, 90), 1000) },
    orch_wakes: { value: ratio(orchTurns, length / HOUR, 1) },

    evidence_share: { value: percent(passed.filter((c) => c.evidence?.trim()).length, passed.length) },
    independent_passed: { value: percent(accepted.filter((t) => independentPassed.has(t.id)).length, accepted.length) },
    reopened: { value: reopened },

    limit_points: { value: limitPoints },
    limit_per_task: { value: limitPoints === null ? null : ratio(limitPoints, accepted.length, 1) },
    runs_ok: { value: percent(countState('done'), countState('done', 'failed', 'timeout', 'lost')) },
    machine_min: { value: round(machine / MIN) },
  }

  return { day: row.day, from: row.from.toISOString(), to: row.to.toISOString(), partial, agents, params: gradeDay(values), hours }
}
