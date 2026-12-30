import type {
  AgentRef,
  AgentSegment,
  AgentState,
  Board,
  BoardAgent,
  BoardAssumption,
  BoardDecision,
  BoardEvent,
  BoardLimit,
  BoardMessage,
  BoardSystem,
  BoardTask,
  BoardThread,
  DecisionOption,
  MessageType,
  QueueItem,
  RunItem,
  TaskStatus,
  WaitTarget,
} from '#shared/board'
import { q, one } from '../utils/db'
import { type Sys, NEEDS_ANSWER, actionRule, actionWords, charterSections, charterShort, setting } from './core'
import { missingSkills } from './agents'
import type { Fact, Option } from './decisions'
import { type Touch, deliveredToOrchestrators, redoMessages, redoUndoBlock } from './assumptions'

// Доска владельца: одна структура на все пять экранов дашборда, собранная по всем системам.
// Здесь ничего не хранится и не выдумывается: всё выводится из таблиц хаба на момент запроса.

const DAY = 24 * 3600 * 1000
const MAX_MESSAGES = 300
const MAX_EVENTS = 60
const RUNS_PER_SYSTEM = 12

const iso = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString() : null)
const ms = (d: Date | string | null | undefined): number | null => (d ? new Date(d).getTime() : null)
const firstLine = (s: string, max = 160): string => (s.split('\n').find((l) => l.trim()) ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const flat = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** Две буквы для кружка: первые буквы двух слов или две первые буквы имени. Союзы пропускаем. */
function initials(name: string, lower = false): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1)
  const two = words.length >= 2 ? words[0]![0]! + words[1]![0]! : (words[0] ?? name.trim()).slice(0, 2)
  if (!two) return '?'
  return lower ? two.toLowerCase() : two[0]!.toUpperCase() + two.slice(1).toLowerCase()
}

interface AgentRow {
  id: number
  system_id: number
  name: string
  role: string
  kind: 'orchestrator' | 'lead' | 'executor' | 'service'
  parent_id: number | null
  inherit: 'fork' | 'brief' | null
  status: 'active' | 'retired'
  unreachable: boolean
  created_at: Date
  retired_at: Date | null
  required_skills: string[]
  sections: string[]
  inc_id: number | null
  inc_state: 'working' | 'idle' | 'ended' | null
  compactions: number | null
  inc_seen: Date | null
  doing: string | null
  doing_at: Date | null
  owner_wait: { text: string; at: string } | null
  incarnations: number
  last_seen: Date | null
  skills: string[]
  undelivered: number
  last_message_at: Date | null
  checkpoint: { at: string; task: string | null; done: string; open: string | null; next: string } | null
}

interface Wait {
  to: WaitTarget
  since: string
  why: string
  ref: string | null
}

/** Отрезок ожидания: y — владельца, a — коллегу, q — места в очереди прогонов. */
interface WaitSpan {
  agent: number
  from: number
  to: number
  kind: 'y' | 'a' | 'q'
}

export async function buildBoard(): Promise<Board> {
  const now = new Date()
  const nowMs = now.getTime()
  const dayAgo = nowMs - DAY

  const [systems, polls, owners, agentRows, seen, lastEvent] = await Promise.all([
    q<Sys>('select id, slug, name, settings, charter from systems order by id'),
    q<{ system_id: number; kind: string; at: Date }>('select system_id, kind, at from service_polls'),
    q<{ id: number }>("select id from agents where kind = 'owner'"),
    q<AgentRow>(
      `select a.id, a.system_id, a.name, a.role, a.kind, a.parent_id, a.inherit, a.status, a.unreachable, a.created_at, a.retired_at,
              a.required_skills, a.sections, i.id as inc_id, i.state as inc_state, i.compactions, i.last_seen_at as inc_seen, i.doing, i.doing_at,
              (select count(*)::int from incarnations x where x.agent_id = a.id) as incarnations,
              (select max(x.last_seen_at) from incarnations x where x.agent_id = a.id) as last_seen,
              coalesce((select json_agg(distinct s.skill) from skill_loads s where s.incarnation_id = i.id), '[]') as skills,
              (select count(*)::int from deliveries d join messages m on m.id = d.message_id and m.cancelled_at is null
                where d.to_agent_id = a.id and d.state = 'pending') as undelivered,
              (select max(m.created_at) from messages m where m.from_agent_id = a.id) as last_message_at,
              (select json_build_object('at', c.created_at, 'task', t.key, 'done', c.done, 'open', c.open, 'next', c.next)
                 from checkpoints c left join tasks t on t.id = c.task_id
                where c.agent_id = a.id order by c.id desc limit 1) as checkpoint,
              (select json_build_object('text', w.text, 'at', w.started_at) from owner_waits w
                where w.agent_id = a.id and w.ended_at is null) as owner_wait
         from agents a
         left join lateral (
           select * from incarnations where agent_id = a.id order by (state <> 'ended') desc, last_seen_at desc limit 1
         ) i on true
        where a.kind <> 'owner' and (a.status = 'active' or a.retired_at > now() - interval '7 days')
        order by a.system_id, a.id`,
    ),
    one<{ last_event_id: number; at: Date }>('select last_event_id, at from owner_seen'),
    one<{ id: number }>('select coalesce(max(id), 0) as id from events'),
  ])

  const sysById = new Map(systems.map((s) => [s.id, s]))
  const slug = (systemId: number): string => sysById.get(systemId)?.slug ?? String(systemId)
  const ownerIds = new Set(owners.map((o) => o.id))
  const onBoard = new Map(agentRows.map((a) => [a.id, a]))

  /** Ссылка на агента для доски. Владелец — 'you'. Агент, которого на доске нет, — null. */
  const ref = (agentId: number | null | undefined): AgentRef | 'you' | null => {
    if (agentId == null) return null
    if (ownerIds.has(agentId)) return 'you'
    const a = onBoard.get(agentId)
    return a ? `${slug(a.system_id)}:${a.id}` : null
  }
  const agentName = (agentId: number | null | undefined): string =>
    agentId != null && ownerIds.has(agentId) ? 'Владелец' : (onBoard.get(agentId ?? -1)?.name ?? 'Хаб')

  // ---------- задачи ----------
  const [taskRows, checkRows, depRows, logRows, taskThreads] = await Promise.all([
    q<any>(
      `select t.id, t.system_id, t.key, t.title, t.goal, t.status, t.owner_id, t.blocked_reason, t.blocked_on_id,
              t.updated_at, t.accepted_at, t.released_at, t.release_label
         from tasks t order by t.updated_at desc limit 500`,
    ),
    q<any>('select c.id, c.task_id, c.title, c.required, c.independent, c.state, c.evidence, c.checked_by, c.checked_at from task_checks c order by c.id'),
    q<{ task_id: number; key: string }>('select x.task_id, d.key from task_deps x join tasks d on d.id = x.depends_on_id order by d.key'),
    q<any>(
      `select * from (
         select l.id, l.task_id, l.at, l.agent_id, l.from_status, l.to_status, l.note,
                row_number() over (partition by l.task_id order by l.id desc) as n
           from task_log l) x where n <= 30 order by id`,
    ),
    q<{ task_id: number; id: number }>('select distinct on (task_id) task_id, id from threads where task_id is not null order by task_id, id'),
  ])
  const taskById = new Map<number, any>(taskRows.map((t) => [t.id, t]))
  const group = <T extends Record<string, any>>(rows: T[], key: string): Map<number, T[]> => {
    const m = new Map<number, T[]>()
    for (const r of rows) {
      const list = m.get(r[key])
      if (list) list.push(r)
      else m.set(r[key], [r])
    }
    return m
  }
  const checksByTask = group(checkRows, 'task_id')
  const depsByTask = group(depRows, 'task_id')
  const logByTask = group(logRows, 'task_id')
  const threadByTask = new Map(taskThreads.map((t) => [t.task_id, t.id]))

  // ---------- решения ----------
  const decisionRows = await q<any>(
    `select d.* from decisions d
      where d.status in ('open', 'provisional') or d.decided_at > now() - interval '7 days' or d.cancel_state = 'sent'
         or d.rollback_state = 'sent'
      order by d.id`,
  )
  const [blockRows, resultDeliveries, sourceThreads, cardAssumptions] = await Promise.all([
    q<{ decision_id: number; task_id: number; note: string | null }>(
      'select decision_id, task_id, note from decision_blocks where decision_id = any($1::int[]) order by task_id',
      [decisionRows.map((d) => d.id)],
    ),
    q<{ message_id: number; to_agent_id: number; state: string; delivered_at: Date | null; kind: string }>(
      `select x.message_id, x.to_agent_id, x.state, x.delivered_at, a.kind from deliveries x join agents a on a.id = x.to_agent_id
        where a.kind <> 'owner' and x.message_id = any($1::bigint[])`,
      [decisionRows.map((d) => d.result_message_id).filter(Boolean)],
    ),
    q<{ id: number; thread_id: number }>('select id, thread_id from messages where id = any($1::bigint[])', [
      decisionRows.map((d) => d.message_id).filter(Boolean),
    ]),
    q<{ id: number; decision_id: number }>('select id, decision_id from assumptions where decision_id = any($1::int[]) order by id desc', [
      decisionRows.map((d) => d.id),
    ]),
  ])
  /** Допущение, которое подтверждает карточка. */
  const assumptionOfDecision = new Map(cardAssumptions.map((a) => [a.decision_id, a.id]))
  const blocksByDecision = group(blockRows, 'decision_id')
  const deliveriesByMessage = group(resultDeliveries, 'message_id')
  const threadOfMessage = new Map(sourceThreads.map((m) => [m.id, m.thread_id]))

  /** Где ответ владельца на пути к тем, кто его исполняет. */
  interface Handoff {
    handoff: BoardDecision['handoff']
    /** Кому ответ ещё идёт. */
    pendingTo: number | null
    deliveredAt: number | null
    /** Кто несёт ответ команде: сами они его не ждут. */
    carriers: Set<number>
  }
  const handoffOf = (d: any): Handoff => {
    const none = new Set<number>()
    if (d.status === 'open' || d.status === 'provisional' || d.status === 'withdrawn') return { handoff: 'none', pendingTo: null, deliveredAt: null, carriers: none }
    const all = d.result_message_id ? (deliveriesByMessage.get(d.result_message_id) ?? []) : []
    // Исполняет решение оркестратор, поэтому смотрим на доставку ему. Нет оркестраторов — на всех получателей.
    const side = all.some((x) => x.kind === 'orchestrator') ? all.filter((x) => x.kind === 'orchestrator') : all
    const carriers = new Set(side.map((x) => x.to_agent_id))
    const got = side.filter((x) => x.state === 'delivered')
    const at = got.map((x) => ms(x.delivered_at)).filter((x): x is number => x != null)
    const deliveredAt = at.length ? Math.min(...at) : null
    if (d.executed_at) return { handoff: 'executed', pendingTo: null, deliveredAt, carriers }
    const waiting = side.find((x) => x.state === 'pending')
    if (got.length || !waiting) return { handoff: 'delivered', pendingTo: null, deliveredAt, carriers }
    return { handoff: 'pending', pendingTo: waiting.to_agent_id, deliveredAt: null, carriers }
  }

  const decisions: BoardDecision[] = []
  /** Открытое решение, которое держит задачу: ключ по номеру задачи. */
  const openDecisionOfTask = new Map<number, string>()
  /**
   * Кого держит решение: для ожидания сейчас и для отрезков графика.
   * Сама карточка ожидания не создаёт: решение держит только ответственных за задачи, которые из-за него стоят.
   * owners — ответственные за ещё не законченные задачи, everOwners — за все, что решение держало.
   */
  const decisionHolds: Array<{ d: any; owners: Set<number>; everOwners: Set<number>; handoff: Handoff }> = []
  /** Задачи, которые сейчас стоят из-за открытого решения или ответа в пути: работой они не считаются. */
  const heldNow = new Set<number>()
  /** Открытые вопросы владельцу по автору карточки. */
  const asksOf = new Map<number, Array<{ key: string; at: string }>>()
  const FINISHED = new Set(['ACCEPTED', 'STALE'])
  for (const d of decisionRows) {
    const sys = sysById.get(d.system_id)
    if (!sys) continue
    const blocks = blocksByDecision.get(d.id) ?? []
    const h = handoffOf(d)
    const owners = new Set<number>()
    const everOwners = new Set<number>()
    const holding = d.status === 'open' || h.handoff === 'pending'
    for (const b of blocks) {
      const t = taskById.get(b.task_id)
      if (d.status === 'open' && !openDecisionOfTask.has(b.task_id)) openDecisionOfTask.set(b.task_id, d.key)
      if (!t) continue
      if (t.owner_id != null) everOwners.add(t.owner_id)
      if (FINISHED.has(t.status)) continue
      if (t.owner_id != null) owners.add(t.owner_id)
      if (holding) heldNow.add(t.id)
    }
    decisionHolds.push({ d, owners, everOwners, handoff: h })
    if (d.status === 'open' && d.created_by != null) {
      const ask = { key: d.key as string, at: iso(d.created_at)! }
      const list = asksOf.get(d.created_by)
      if (list) list.push(ask)
      else asksOf.set(d.created_by, [ask])
    }
    const task = d.task_id ? taskById.get(d.task_id) : null
    decisions.push({
      key: d.key,
      system: sys.slug,
      kind: d.provisional_option ? 'temp' : d.kind,
      question: d.question,
      short: d.short ?? flat(firstLine(d.question, 200), 70),
      from: ref(d.created_by) as AgentRef | null,
      at: iso(d.created_at)!,
      task: task?.key ?? null,
      thread: d.thread_id ?? (d.message_id ? threadOfMessage.get(d.message_id) : null) ?? (d.task_id ? threadByTask.get(d.task_id) : null) ?? null,
      message: d.message_id ?? null,
      options: (d.options as Option[]).map(
        (o): DecisionOption => ({
          id: o.id,
          // Последствия одной строкой не делятся на «за» и «против»: оставляем их в названии.
          title: o.consequences && !o.pros?.length && !o.cons?.length ? `${o.title}: ${o.consequences}` : o.title,
          pros: o.pros ?? [],
          cons: o.cons ?? [],
          cost: o.cost ?? null,
          undo: o.undo ?? null,
          against: (o.against ?? []).map((id) => ref(id)).filter((r): r is AgentRef => Boolean(r) && r !== 'you'),
        }),
      ),
      recommendation: d.recommendation,
      yesLabel: d.yes_label,
      action: d.action,
      irreversible: d.irreversible,
      undoNote: actionRule(sys, d.action).undo,
      words: actionWords(sys, d.action),
      facts: ((d.facts ?? []) as Fact[]).map((f) => ({ label: f.label, value: f.value })),
      assumption: assumptionOfDecision.get(d.id) ?? null,
      rollback: d.rollback_state ?? null,
      ifSilent: d.if_silent,
      context: d.context,
      provisional: d.provisional_option ? { option: d.provisional_option, by: ref(d.provisional_by) as AgentRef | null } : null,
      frees: blocks
        .map((b) => ({ b, t: taskById.get(b.task_id) }))
        .filter((x) => x.t)
        .map(({ b, t }) => ({ task: t.key as string, status: t.status as TaskStatus, owner: ref(t.owner_id) as AgentRef | null, note: b.note })),
      status: d.status,
      chosen: d.chosen,
      decidedAt: iso(d.decided_at),
      note: d.note,
      handoff: h.handoff,
      cancel: d.cancel_state,
    })
  }

  const tasks: BoardTask[] = taskRows
    .filter((t) => sysById.has(t.system_id))
    .map((t) => ({
      key: t.key,
      system: slug(t.system_id),
      title: t.title,
      goal: t.goal,
      status: t.status,
      owner: ref(t.owner_id) as AgentRef | null,
      updatedAt: iso(t.updated_at)!,
      acceptedAt: iso(t.accepted_at),
      releasedAt: iso(t.released_at),
      releaseLabel: t.release_label,
      deps: (depsByTask.get(t.id) ?? []).map((d) => d.key),
      decision: openDecisionOfTask.get(t.id) ?? null,
      blockedOn: t.status === 'BLOCKED' ? (ref(t.blocked_on_id) as AgentRef | null) : null,
      blockedReason: t.status === 'BLOCKED' ? t.blocked_reason : null,
      checks: (checksByTask.get(t.id) ?? []).map((c) => ({
        id: c.id,
        title: c.title,
        required: c.required,
        independent: c.independent,
        state: c.state,
        evidence: c.evidence,
        checkedBy: ref(c.checked_by) as AgentRef | null,
        checkedAt: iso(c.checked_at),
      })),
      log: (logByTask.get(t.id) ?? []).map((l) => ({
        at: iso(l.at)!,
        by: ref(l.agent_id) as AgentRef | null,
        from: l.from_status,
        to: l.to_status,
        note: l.note,
      })),
      thread: threadByTask.get(t.id) ?? null,
    }))

  // ---------- очередь прогонов ----------
  const [queueRows, runRows, typicalRows] = await Promise.all([
    q<any>("select h.* from heavy_runs h where h.state in ('waiting', 'running') order by h.state = 'running' desc, h.place, h.id"),
    q<any>(
      `select * from (
         select h.*, row_number() over (partition by h.system_id order by h.finished_at desc) as n
           from heavy_runs h where h.state in ('done', 'failed', 'timeout', 'lost')) x
        where n <= $1 order by finished_at desc`,
      [RUNS_PER_SYSTEM],
    ),
    // Обычная длительность: медиана успешных прогонов с той же меткой в той же системе.
    q<{ system_id: number; label: string; minutes: number }>(
      `select h.system_id, h.label,
              percentile_cont(0.5) within group (order by extract(epoch from h.finished_at - h.started_at)) / 60.0 as minutes
         from heavy_runs h
        where h.state = 'done' and h.started_at is not null and h.finished_at is not null
          and (h.system_id, h.label) in (select system_id, label from heavy_runs where state in ('waiting', 'running'))
        group by h.system_id, h.label`,
    ),
  ])
  const round1 = (n: number) => Math.round(n * 10) / 10
  const typical = new Map(typicalRows.map((t) => [`${t.system_id}|${t.label}`, round1(Number(t.minutes))]))
  const queue: QueueItem[] = queueRows
    .filter((h) => sysById.has(h.system_id))
    .map((h) => ({
      id: h.id,
      system: slug(h.system_id),
      agent: ref(h.agent_id) as AgentRef | null,
      label: h.label || h.command,
      state: h.state,
      host: h.host,
      queuedAt: iso(h.queued_at)!,
      startedAt: iso(h.started_at),
      maxMinutes: h.max_minutes,
      typicalMin: typical.get(`${h.system_id}|${h.label}`) ?? null,
    }))
  const runs: RunItem[] = runRows
    .filter((h) => sysById.has(h.system_id))
    .map((h) => ({
      id: h.id,
      system: slug(h.system_id),
      agent: ref(h.agent_id) as AgentRef | null,
      label: h.label || h.command,
      host: h.host,
      minutes: h.started_at ? round1((ms(h.finished_at)! - ms(h.started_at)!) / 60000) : 0,
      result: h.state === 'done' ? 'ok' : 'fail',
      note: h.note ?? (h.state === 'timeout' ? 'оборван по времени' : h.state === 'lost' ? 'клиент пропал, не сообщив итог' : null),
      at: iso(h.finished_at)!,
    }))

  // ---------- кто кого ждёт ----------
  const openQuestions = await q<{ id: number; from_agent_id: number; created_at: Date; body: string; to: Array<{ id: number }> | null }>(
    `select m.id, m.from_agent_id, m.created_at, m.body,
            (select json_agg(json_build_object('id', d.to_agent_id) order by d.id)
               from deliveries d where d.message_id = m.id and d.state <> 'cancelled') as to
       from messages m
      where m.type = any($1) and m.answered_at is null and m.cancelled_at is null and m.from_agent_id is not null
      order by m.id`,
    [NEEDS_ANSWER],
  )

  /** Есть ли у агента работа помимо задач, которые стоят из-за решения: другая его задача в RUNNING. */
  const busyMemo = new Map<number, boolean>()
  const busyElsewhere = (agentId: number): boolean => {
    let busy = busyMemo.get(agentId)
    if (busy === undefined) {
      busy = taskRows.some((t) => t.owner_id === agentId && t.status === 'RUNNING' && !heldNow.has(t.id))
      busyMemo.set(agentId, busy)
    }
    return busy
  }

  const waitOf = (a: AgentRow): Wait | null => {
    const self = ref(a.id)
    // Агент сам сказал, что ждёт владельца в своём чате. Это важнее всего, что хаб выводит из данных.
    if (a.owner_wait) return { to: 'you', since: iso(a.owner_wait.at)!, why: a.owner_wait.text, ref: null }
    // (а) Решения. Агент ждёт, только если из-за решения стоит его собственная задача и другой работы у него нет:
    // открытое решение ждёт владельца; принятое, но не доставленное — оркестратора, которому оно идёт.
    const held = busyElsewhere(a.id) ? [] : decisionHolds.filter((h) => h.owners.has(a.id))
    const open = held.filter((h) => h.d.status === 'open').sort((x, y) => ms(x.d.created_at)! - ms(y.d.created_at)!)[0]
    if (open) return { to: 'you', since: iso(open.d.created_at)!, why: open.d.short ?? firstLine(open.d.question), ref: open.d.key }
    const transit = held
      .filter((h) => h.handoff.handoff === 'pending' && !h.handoff.carriers.has(a.id) && ref(h.handoff.pendingTo))
      .sort((x, y) => ms(x.d.decided_at)! - ms(y.d.decided_at)!)[0]
    if (transit) {
      return { to: ref(transit.handoff.pendingTo)!, since: iso(transit.d.decided_at)!, why: `ответ владельца по ${transit.d.key} в пути`, ref: transit.d.key }
    }
    // (б) Вопрос, «Мешает» или возражение без ответа.
    for (const m of openQuestions) {
      if (m.from_agent_id !== a.id) continue
      const targets = (m.to ?? []).map((t) => ref(t.id)).filter((t): t is string => Boolean(t) && t !== self)
      const to = targets.includes('you') ? 'you' : targets[0]
      if (to) return { to, since: iso(m.created_at)!, why: firstLine(m.body), ref: null }
    }
    // (в) Задача стоит и ждёт кого-то.
    const blocked = taskRows
      .filter((t) => t.owner_id === a.id && t.status === 'BLOCKED' && t.blocked_on_id !== a.id && ref(t.blocked_on_id))
      .sort((x, y) => ms(x.updated_at)! - ms(y.updated_at)!)[0]
    if (blocked) return { to: ref(blocked.blocked_on_id)!, since: iso(blocked.updated_at)!, why: blocked.blocked_reason ?? `задача ${blocked.key} стоит`, ref: null }
    // (г) Место в очереди прогонов.
    const queued = queueRows.find((h) => h.agent_id === a.id && h.state === 'waiting')
    if (queued) return { to: 'queue', since: iso(queued.queued_at)!, why: queued.label || 'место в очереди прогонов', ref: null }
    return null
  }

  // ---------- отрезки графика за сутки ----------
  const [stateEvents, askedSpans, blockLog, heavySpans, talkSpans] = await Promise.all([
    q<{ id: number; at: Date; kind: string; agent: number; state: string | null }>(
      `select * from (
         (select e.id, e.at, e.kind, (e.ref->>'agent')::int as agent, e.ref->>'state' as state
            from events e
           where e.kind in ('agent_state', 'agent_joined') and e.at > now() - interval '24 hours' and e.ref->>'agent' is not null)
         union all
         (select distinct on (e.ref->>'agent') e.id, e.at, e.kind, (e.ref->>'agent')::int as agent, e.ref->>'state' as state
            from events e
           where e.kind in ('agent_state', 'agent_joined') and e.at <= now() - interval '24 hours' and e.ref->>'agent' is not null
           order by e.ref->>'agent', e.id desc)
       ) x order by at, id`,
    ),
    q<{ from_agent_id: number; created_at: Date; until: Date | null; to_owner: boolean }>(
      `select m.from_agent_id, m.created_at, coalesce(m.answered_at, m.cancelled_at) as until,
              exists (select 1 from deliveries d join agents a on a.id = d.to_agent_id
                       where d.message_id = m.id and a.kind = 'owner') as to_owner
         from messages m
        where m.type = any($1) and m.from_agent_id is not null
          and coalesce(m.answered_at, m.cancelled_at, now()) > now() - interval '24 hours'`,
      [NEEDS_ANSWER],
    ),
    q<{ task_id: number; at: Date; from_status: string | null; to_status: string | null }>(
      `select l.task_id, l.at, l.from_status, l.to_status from task_log l join tasks t on t.id = l.task_id
        where (l.to_status = 'BLOCKED' or l.from_status = 'BLOCKED') and (l.at > now() - interval '24 hours' or t.status = 'BLOCKED')
        order by l.task_id, l.id`,
    ),
    q<{ agent_id: number; queued_at: Date; until: Date | null }>(
      `select h.agent_id, h.queued_at, coalesce(h.started_at, h.finished_at) as until from heavy_runs h
        where h.agent_id is not null and coalesce(h.started_at, h.finished_at, now()) > now() - interval '24 hours'`,
    ),
    q<{ agent_id: number; started_at: Date; ended_at: Date | null }>(
      "select agent_id, started_at, ended_at from owner_waits where coalesce(ended_at, now()) > now() - interval '24 hours'",
    ),
  ])

  const spans: WaitSpan[] = []
  for (const h of decisionHolds) {
    // Временное решение никого не держит: по нему работа идёт.
    if (h.d.provisional_option) continue
    const from = ms(h.d.created_at)!
    const decided = ms(h.d.decided_at)
    // Отрезок, который длится сейчас, рисуем по тому же правилу, что и состояние: у агента стоит своя задача
    // и другой работы нет. Про прошлое журнал этого не хранит: там ждал каждый, чью задачу решение держало.
    const lasting = decided == null || h.handoff.handoff === 'pending'
    const agents = lasting ? [...h.owners].filter((agent) => !busyElsewhere(agent)) : [...h.everOwners]
    for (const agent of agents) {
      spans.push({ agent, from, to: decided ?? nowMs, kind: 'y' })
      // Ответ в пути: ждут уже не владельца, а оркестратора.
      if (decided && !h.handoff.carriers.has(agent) && (h.handoff.handoff === 'pending' || h.handoff.deliveredAt)) {
        spans.push({ agent, from: decided, to: h.handoff.deliveredAt ?? nowMs, kind: 'a' })
      }
    }
  }
  for (const m of askedSpans) spans.push({ agent: m.from_agent_id, from: ms(m.created_at)!, to: ms(m.until) ?? nowMs, kind: m.to_owner ? 'y' : 'a' })
  for (const h of heavySpans) spans.push({ agent: h.agent_id, from: ms(h.queued_at)!, to: ms(h.until) ?? nowMs, kind: 'q' })
  for (const w of talkSpans) spans.push({ agent: w.agent_id, from: ms(w.started_at)!, to: ms(w.ended_at) ?? nowMs, kind: 'y' })
  {
    // Задача в BLOCKED: отрезки между записью «встала» и следующей записью журнала.
    let task = -1
    let since: number | null = null
    const close = (until: number) => {
      const t = taskById.get(task)
      if (t?.owner_id != null && since != null) {
        // Кого ждали в прошлом, журнал не хранит. Про владельца знаем только для блокировки, которая длится сейчас.
        spans.push({ agent: t.owner_id, from: since, to: until, kind: until === nowMs && ownerIds.has(t.blocked_on_id) ? 'y' : 'a' })
      }
      since = null
    }
    for (const l of blockLog) {
      if (l.task_id !== task) {
        if (since != null) close(nowMs)
        task = l.task_id
      }
      if (l.to_status === 'BLOCKED') since = since ?? ms(l.at)!
      else {
        // Начало блокировки осталось за пределами выборки: считаем от начала суток.
        since = since ?? dayAgo
        close(ms(l.at)!)
      }
    }
    if (since != null) close(nowMs)
  }
  const spansByAgent = group(spans, 'agent')
  const stateByAgent = group(stateEvents, 'agent')
  // Владельца ждать важнее, чем коллегу, коллегу — важнее, чем очередь: как в правиле состояния.
  const SPAN_ORDER: Array<WaitSpan['kind']> = ['y', 'a', 'q']

  const segmentsOf = (a: AgentRow): AgentSegment[] => {
    const start = Math.max(dayAgo, ms(a.created_at)!)
    const end = a.status === 'retired' ? Math.min(nowMs, ms(a.retired_at) ?? nowMs) : nowMs
    if (end <= start) return []
    // Основа: работал или простаивал, по событиям сессии. Закрытая сессия без новой — простой.
    const base = (stateByAgent.get(a.id) ?? []).map((e) => ({
      at: ms(e.at)!,
      kind: (e.kind === 'agent_joined' || e.state === 'working' ? 'w' : 'i') as 'w' | 'i',
    }))
    const waits = (spansByAgent.get(a.id) ?? []).filter((s) => s.to > start && s.from < end)
    const cuts = new Set<number>([start, end])
    for (const b of base) if (b.at > start && b.at < end) cuts.add(b.at)
    for (const w of waits) {
      if (w.from > start && w.from < end) cuts.add(w.from)
      if (w.to > start && w.to < end) cuts.add(w.to)
    }
    const points = [...cuts].sort((x, y) => x - y)
    const out: Array<{ from: number; to: number; kind: AgentSegment['kind'] }> = []
    for (let i = 0; i + 1 < points.length; i++) {
      const from = points[i]!
      const to = points[i + 1]!
      const mid = (from + to) / 2
      const covering = waits.filter((w) => w.from <= mid && w.to > mid)
      let kind: AgentSegment['kind'] | null = SPAN_ORDER.find((k) => covering.some((w) => w.kind === k)) ?? null
      if (!kind) {
        // Последнее событие сессии не позже начала отрезка. Нет такого — состояние неизвестно, отрезок не рисуем.
        for (const b of base) if (b.at <= from) kind = b.kind
      }
      if (!kind) continue
      const prev = out[out.length - 1]
      if (prev && prev.kind === kind && prev.to === from) prev.to = to
      else out.push({ from, to, kind })
    }
    return out.map((s) => ({
      from: new Date(s.from).toISOString(),
      to: s.to === end && a.status !== 'retired' ? null : new Date(s.to).toISOString(),
      kind: s.kind,
    }))
  }

  // ---------- агенты ----------
  const TASK_RANK: Record<string, number> = { RUNNING: 0, BLOCKED: 1, REVIEW: 2, READY: 3, PENDING: 4 }
  const currentTask = (agentId: number): string | null => {
    const mine = taskRows.filter((t) => t.owner_id === agentId && t.status in TASK_RANK)
    mine.sort((x, y) => TASK_RANK[x.status]! - TASK_RANK[y.status]! || ms(y.updated_at)! - ms(x.updated_at)!)
    return mine[0]?.key ?? null
  }

  const agents: BoardAgent[] = []
  for (const a of agentRows) {
    const sys = sysById.get(a.system_id)
    if (!sys) continue
    const wait = a.status === 'retired' ? null : waitOf(a)
    const live = a.inc_id != null && a.inc_state !== 'ended'
    const muteMs = setting(sys, 'mute_after_min') * 60_000
    let state: AgentState
    if (a.status === 'retired') state = 'end'
    else if (wait) state = wait.to === 'you' ? 'you' : wait.to === 'queue' ? 'queue' : 'wait'
    else if (live && a.inc_state === 'working' && nowMs - (ms(a.inc_seen) ?? nowMs) > muteMs) state = 'mute'
    else if (!live || a.inc_state === 'idle') state = 'idle'
    else state = 'work'
    const said = Math.max(ms(a.last_message_at) ?? 0, ms(a.doing_at) ?? 0)
    agents.push({
      id: ref(a.id)!,
      system: sys.slug,
      name: a.name,
      initials: initials(a.name),
      role: a.role,
      kind: a.kind,
      parent: ref(a.parent_id) as AgentRef | null,
      inherit: a.inherit,
      born: iso(a.created_at)!,
      ended: a.status === 'retired' ? iso(a.retired_at ?? now) : null,
      skills: a.skills,
      missing: missingSkills(a.required_skills, a.skills),
      doing: a.doing,
      lastSaid: said ? new Date(said).toISOString() : null,
      lastSeen: iso(a.last_seen),
      task: currentTask(a.id),
      sections: a.sections ?? [],
      state,
      wait,
      compactions: a.compactions ?? 0,
      incarnations: a.incarnations,
      undelivered: a.undelivered,
      unreachable: a.unreachable,
      segments: segmentsOf(a),
      asks: asksOf.get(a.id) ?? [],
      checkpoint: a.checkpoint ? { ...a.checkpoint, at: iso(a.checkpoint.at)! } : null,
      outcome: null,
      subType: null,
    })
  }

  // Временные помощники: за последние сутки и все незавершённые.
  const subRows = await q<any>(
    `select r.id, r.agent_type, r.description, r.brief, r.outcome, r.started_at, r.ended_at, t.key as task,
            i.agent_id, i.state as inc_state, i.ended_at as inc_ended_at, i.last_seen_at as inc_seen,
            coalesce((select json_agg(distinct s.skill) from skill_loads s where s.subagent_run_id = r.id), '[]') as skills
       from subagent_runs r join incarnations i on i.id = r.incarnation_id left join tasks t on t.id = r.task_id
      where i.agent_id is not null and (r.ended_at is null or r.started_at > now() - interval '24 hours')
      order by r.id`,
  )
  for (const r of subRows) {
    const parent = onBoard.get(r.agent_id)
    const sys = parent ? sysById.get(parent.system_id) : null
    if (!parent || !sys) continue
    // Помощник не переживает сессию родителя: если она закрыта, а конца нет, концом считаем её закрытие.
    const ended = ms(r.ended_at) ?? (r.inc_state === 'ended' ? (ms(r.inc_ended_at) ?? ms(r.inc_seen)) : null)
    const started = ms(r.started_at)!
    const name = r.description || r.agent_type || 'Временный помощник'
    const stale = nowMs - (ms(r.inc_seen) ?? nowMs) > setting(sys, 'mute_after_min') * 60_000
    const from = Math.max(started, dayAgo)
    const to = ended ?? nowMs
    agents.push({
      id: `${sys.slug}:s${r.id}`,
      system: sys.slug,
      name,
      initials: initials(name, true),
      role: 'Временный помощник',
      kind: 'sub',
      parent: ref(parent.id) as AgentRef,
      inherit: 'brief',
      born: iso(r.started_at)!,
      ended: ended ? new Date(ended).toISOString() : null,
      skills: r.skills,
      missing: [],
      doing: r.brief || r.description || null,
      lastSaid: null,
      lastSeen: ended ? new Date(ended).toISOString() : iso(r.inc_seen),
      task: r.task,
      sections: [],
      state: ended ? 'end' : stale ? 'mute' : 'work',
      wait: null,
      compactions: 0,
      incarnations: 1,
      undelivered: 0,
      unreachable: false,
      segments: to > from ? [{ from: new Date(from).toISOString(), to: ended ? new Date(to).toISOString() : null, kind: 'w' }] : [],
      asks: [],
      checkpoint: null,
      outcome: r.outcome,
      subType: r.agent_type,
    })
  }

  // ---------- ветки и сообщения ----------
  const messageRows = await q<any>(
    `select m.id, m.system_id, m.thread_id, m.from_agent_id, m.type, m.body, m.created_at, m.reply_to, m.cancelled_at, m.answered_at,
            s.state as summary_state, s.text as summary, s.flag_reason,
            coalesce((select json_agg(json_build_object('to', d.to_agent_id, 'state', d.state) order by d.id)
                        from deliveries d where d.message_id = m.id), '[]') as delivery
       from messages m left join summaries s on s.message_id = m.id
      where m.created_at > now() - interval '7 days'
      order by m.id desc limit $1`,
    [MAX_MESSAGES],
  )
  messageRows.reverse()
  const threadRows = await q<{ id: number; system_id: number; title: string; task: string | null }>(
    'select t.id, t.system_id, t.title, k.key as task from threads t left join tasks k on k.id = t.task_id where t.id = any($1::int[])',
    [[...new Set(messageRows.map((m) => m.thread_id))]],
  )
  const threadById = new Map(threadRows.map((t) => [t.id, t]))
  // Сообщения «решил сам»: ими агенты сообщили о допущениях средней ступени.
  const saidAssumptions = await q<{ id: number; message_id: number }>('select id, message_id from assumptions where message_id = any($1::bigint[])', [
    messageRows.map((m) => m.id),
  ])
  const assumptionOfMessage = new Map(saidAssumptions.map((a) => [a.message_id, a.id]))

  // Ссылки из текста: только на то, что есть на доске, иначе переход вёл бы в никуда.
  const keysBySystem = new Map<string, string[]>()
  for (const x of [...tasks, ...decisions]) {
    const list = keysBySystem.get(x.system)
    if (list) list.push(x.key)
    else keysBySystem.set(x.system, [x.key])
  }
  const finders = new Map<string, RegExp | null>()
  const finder = (system: string): RegExp | null => {
    if (!finders.has(system)) {
      const keys = (keysBySystem.get(system) ?? []).sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      finders.set(system, keys.length ? new RegExp(`(?<![\\p{L}\\p{N}_-])(${keys.join('|')})(?![\\p{L}\\p{N}_]|-[\\p{L}\\p{N}])`, 'gu') : null)
    }
    return finders.get(system)!
  }

  const messagesByThread = new Map<number, BoardMessage[]>()
  for (const m of messageRows) {
    const t = threadById.get(m.thread_id)
    if (!t || !sysById.has(m.system_id)) continue
    const refs = new Set<string>()
    if (t.task) refs.add(t.task)
    const re = finder(slug(m.system_id))
    if (re) for (const hit of (m.body as string).matchAll(re)) refs.add(hit[1]!)
    const delivery = (m.delivery as Array<{ to: number; state: 'pending' | 'delivered' | 'cancelled' }>)
      .map((d) => ({ to: ref(d.to), state: d.state }))
      .filter((d): d is { to: string; state: 'pending' | 'delivered' | 'cancelled' } => Boolean(d.to))
    const message: BoardMessage = {
      id: m.id,
      thread: m.thread_id,
      from: ref(m.from_agent_id),
      to: delivery.map((d) => d.to),
      type: m.type as MessageType,
      at: iso(m.created_at)!,
      refs: [...refs],
      summary: m.summary_state === 'ready' || m.summary_state === 'flagged' ? m.summary : null,
      summaryState: m.summary_state === 'ready' ? 'ready' : m.summary_state === 'flagged' ? 'flagged' : 'pending',
      flagReason: m.summary_state === 'flagged' ? (m.flag_reason ?? null) : null,
      assumption: assumptionOfMessage.get(m.id) ?? null,
      body: m.body,
      cancelled: Boolean(m.cancelled_at),
      answered: NEEDS_ANSWER.includes(m.type) ? Boolean(m.answered_at) : null,
      replyTo: m.reply_to,
      delivery,
    }
    const list = messagesByThread.get(m.thread_id)
    if (list) list.push(message)
    else messagesByThread.set(m.thread_id, [message])
  }
  const threads: BoardThread[] = []
  for (const [id, list] of messagesByThread) {
    const t = threadById.get(id)!
    const participants = new Set<string>()
    for (const m of list) {
      if (m.from) participants.add(m.from)
      for (const to of m.to) participants.add(to)
    }
    // Спор: последнее возражение ветки и первый итог после него.
    const objection = [...list].reverse().find((m) => m.type === 'objection' && !m.cancelled)
    threads.push({
      id,
      system: slug(t.system_id),
      title: t.title,
      task: t.task,
      messages: list,
      participants: [...participants],
      lastAt: list[list.length - 1]!.at,
      dispute: objection
        ? {
            objection: objection.id,
            against: objection.replyTo,
            ended: list.find((m) => m.id > objection.id && m.type === 'result' && !m.cancelled)?.id ?? null,
          }
        : null,
    })
  }
  threads.sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt))

  // ---------- остальное ----------
  const [events, limit, assumptionRows] = await Promise.all([
    boardEvents(seen?.last_event_id ?? 0, { slug, ref, agentName, sysById }),
    boardLimit(nowMs),
    q<any>(
      `select s.id, s.system_id, s.agent_id, s.text, s.touches, s.level, s.status, s.created_at, s.reviewed_at, s.message_id, s.redo_message_id,
              s.about, s.withdrawn_at, s.withdrawn_by, s.withdraw_reason,
              t.key as task, r.key as redo_task, d.key as decision, d.status as decision_status, d.result_message_id as decision_message
         from assumptions s left join tasks t on t.id = s.task_id left join tasks r on r.id = s.redo_task_id
         left join decisions d on d.id = s.decision_id
        where s.status = 'open' or s.reviewed_at > now() - interval '7 days' or s.withdrawn_at > now() - interval '7 days'
        order by s.id desc limit 300`,
    ),
  ])
  // Переделку можно вернуть в разбор, пока сообщение о ней не получил ни один оркестратор.
  const redoDelivered = await deliveredToOrchestrators({ q, one }, assumptionRows.filter((s) => s.status === 'redo').flatMap(redoMessages))
  const assumptions: BoardAssumption[] = assumptionRows
    .filter((s) => sysById.has(s.system_id))
    .map((s) => ({
      id: s.id,
      system: slug(s.system_id),
      agent: ref(s.agent_id) as AgentRef | null,
      task: s.task,
      at: iso(s.created_at)!,
      text: s.text,
      about: s.about,
      touches: s.touches as Touch[],
      level: s.level,
      decision: s.decision,
      status: s.status,
      reviewedAt: iso(s.reviewed_at),
      redoTask: s.redo_task,
      undoable: s.status === 'ok' || (s.status === 'redo' && redoUndoBlock(s, redoDelivered) === null),
      message: s.message_id ?? null,
      withdrawn: s.withdrawn_at ? { at: iso(s.withdrawn_at)!, by: ref(s.withdrawn_by) as AgentRef | null, reason: s.withdraw_reason } : null,
    }))

  const pollAt = (systemId: number, kind: string) => iso(polls.find((p) => p.system_id === systemId && p.kind === kind)?.at)
  const boardSystems: BoardSystem[] = systems.map((s) => {
    const orchestrators = agentRows.filter((a) => a.system_id === s.id && a.kind === 'orchestrator')
    return {
      id: s.slug,
      name: s.name,
      short: charterShort(s),
      orchestrator: ref((orchestrators.find((a) => a.status === 'active') ?? orchestrators[0])?.id) as AgentRef | null,
      ringPollAt: pollAt(s.id, 'ring'),
      summaryPollAt: pollAt(s.id, 'summary'),
      sections: charterSections(s),
    }
  })

  return {
    now: now.toISOString(),
    seenAt: iso(seen?.at),
    lastEventId: lastEvent?.id ?? 0,
    // Порог у каждой системы свой, состояние «молчит» посчитано по нему. Здесь — самый строгий из порогов.
    muteAfterMin: Math.min(...(systems.length ? systems : [{ settings: {} }]).map((s) => setting(s, 'mute_after_min'))),
    systems: boardSystems,
    agents,
    decisions,
    tasks,
    threads,
    events,
    queue,
    runs,
    limit,
    assumptions,
  }
}

async function boardLimit(nowMs: number): Promise<BoardLimit | null> {
  // Лимит один на подписку, поэтому берём последний отчёт по всем системам.
  const last = await one<{ weekly_percent: number; resets_at: Date | null; at: Date }>(
    `select u.weekly_percent, u.at,
            coalesce(u.resets_at, (select x.resets_at from usage_reports x where x.resets_at > now() order by x.at desc limit 1)) as resets_at
       from usage_reports u order by u.at desc, u.id desc limit 1`,
  )
  if (!last) return null
  const resets = ms(last.resets_at)
  const weekPassed = resets == null ? null : Math.max(0, Math.min(100, Math.round(((nowMs - (resets - 7 * DAY)) / (7 * DAY)) * 100)))
  return { used: last.weekly_percent, weekPassed, resetsAt: iso(last.resets_at), reportedAt: iso(last.at)! }
}

interface Names {
  slug: (systemId: number) => string
  ref: (agentId: number | null | undefined) => string | null
  agentName: (agentId: number | null | undefined) => string
  sysById: Map<number, Sys>
}

/** События журнала после отметки владельца, переведённые в шесть видов контракта. По возрастанию времени. */
async function boardEvents(after: number, n: Names): Promise<BoardEvent[]> {
  const rows = await q<{ id: number; system_id: number; kind: string; ref: Record<string, any>; at: Date }>(
    `select e.id, e.system_id, e.kind, e.ref, e.at from events e
      where e.id > $1 and e.system_id is not null and (
            (e.kind = 'decision' and e.ref->>'status' in ('open', 'provisional') and not e.ref ? 'undone')
         or (e.kind = 'assumption' and e.ref->>'level' = 'inform')
         or (e.kind = 'task' and e.ref ? 'from' and e.ref->>'status' in ('ACCEPTED', 'BLOCKED') and e.ref->>'from' <> e.ref->>'status')
         or (e.kind = 'task' and e.ref->>'check_state' = 'failed')
         or (e.kind = 'release')
         or (e.kind = 'heavy' and e.ref->>'state' in ('failed', 'timeout', 'lost'))
         or (e.kind = 'agent_unreachable')
         or (e.kind = 'wait_loop')
         or (e.kind = 'owner_wait' and e.ref->>'state' = 'open')
         or (e.kind = 'message' and e.ref->>'type' = 'objection')
      )
      order by e.id desc limit $2`,
    [after, MAX_EVENTS],
  )
  rows.reverse()
  const ids = (kind: string, field: string): number[] => [
    ...new Set(rows.filter((r) => r.kind === kind).map((r) => Number(r.ref[field])).filter((x) => Number.isInteger(x))),
  ]
  const [decisions, checks, runs, messages, assumptions, taskRows] = await Promise.all([
    q<any>('select id, key, kind, action, short, question, status, created_by, provisional_by from decisions where id = any($1::int[])', [ids('decision', 'decision')]),
    q<any>('select id, title from task_checks where id = any($1::int[])', [ids('task', 'check')]),
    q<any>('select id, label, command from heavy_runs where id = any($1::bigint[])', [ids('heavy', 'run')]),
    q<any>('select id, thread_id, from_agent_id, body from messages where id = any($1::bigint[])', [ids('message', 'message')]),
    q<any>(
      'select s.id, s.text, s.status, s.agent_id, m.thread_id from assumptions s left join messages m on m.id = s.message_id where s.id = any($1::bigint[])',
      [ids('assumption', 'assumption')],
    ),
    q<any>('select id, key, title, blocked_reason from tasks where id = any($1::int[])', [ids('task', 'task')]),
  ])
  const by = (list: any[]) => new Map<number, any>(list.map((x) => [x.id, x]))
  const D = by(decisions)
  const C = by(checks)
  const R = by(runs)
  const M = by(messages)
  const A = by(assumptions)
  const T = by(taskRows)

  const out: BoardEvent[] = []
  for (const e of rows) {
    if (!n.sysById.has(e.system_id)) continue
    const r = e.ref
    let kind: BoardEvent['kind'] | null = null
    let text = ''
    let go = ''
    if (e.kind === 'decision') {
      const d = D.get(Number(r.decision))
      // Карточку отозвали раньше, чем владелец её увидел: рассказывать о ней незачем.
      if (!d || d.status === 'withdrawn') continue
      const what = d.short ?? firstLine(d.question, 120)
      go = `decide/${d.key}`
      if (r.status === 'provisional') {
        kind = 'auto'
        text = r.cancel === 'in-time' ? `Отмену успели: ${d.key} снова действует временно` : `${n.agentName(d.provisional_by ?? d.created_by)} решил сам: ${what}`
      } else {
        kind = 'you'
        if (r.cancel === 'in-time') text = `Отмену успели: ${d.key} снова ждёт вас`
        else {
          const asks = d.action === 'assumption' ? 'просит подтвердить допущение' : d.kind === 'yes' ? 'просит «да»' : 'спрашивает'
          text = `${n.agentName(d.created_by)} ${asks}: ${what}`
        }
      }
    } else if (e.kind === 'assumption') {
      const a = A.get(Number(r.assumption))
      if (!a || a.status === 'withdrawn') continue
      kind = 'auto'
      text = `${n.agentName(a.agent_id)} допустил и сделал сам: ${flat(a.text, 140)}`
      go = a.thread_id ? `feed/${a.thread_id}` : n.ref(a.agent_id) ? `agents/${n.ref(a.agent_id)}` : 'feed'
    } else if (e.kind === 'task') {
      const t = T.get(Number(r.task))
      const key = String(r.key ?? t?.key ?? '')
      go = `tasks/${key}`
      if (r.check_state === 'failed') {
        kind = 'fail'
        text = `Проверка «${C.get(Number(r.check))?.title ?? r.check}» задачи ${key} не прошла`
      } else if (r.status === 'ACCEPTED') {
        kind = 'done'
        text = `Принята задача ${key}${t ? `: ${t.title}` : ''}`
      } else {
        kind = 'stop'
        text = `Задача ${key} встала${t?.blocked_reason ? `: ${flat(t.blocked_reason, 120)}` : ''}`
      }
    } else if (e.kind === 'release') {
      const keys = Array.isArray(r.tasks) ? r.tasks.map(String) : []
      kind = 'done'
      text = `Выпуск «${r.label}»: ${keys.join(', ')}`
      go = keys.length ? `tasks/${keys[0]}` : 'tasks'
    } else if (e.kind === 'heavy') {
      const run = R.get(Number(r.run))
      kind = 'fail'
      const how = r.state === 'timeout' ? 'оборван по времени' : r.state === 'lost' ? 'пропал без итога' : 'упал'
      text = `Прогон «${run?.label || run?.command || r.run}» ${how}`
      go = 'queues'
    } else if (e.kind === 'agent_unreachable') {
      const who = n.ref(Number(r.agent))
      kind = 'stop'
      text = `${n.agentName(Number(r.agent))} недоступен: ${r.why ?? 'не отвечает на звонки'}`
      go = who ? `agents/${who}` : 'agents'
    } else if (e.kind === 'wait_loop') {
      const members: number[] = Array.isArray(r.members) ? r.members.map(Number) : []
      if (members.length < 2) continue
      kind = 'stop'
      text = `Ждут друг друга по кругу: ${[...members, members[0]].map((id) => n.agentName(id)).join(' → ')}. Оркестратору написано`
      go = 'queues'
    } else if (e.kind === 'owner_wait') {
      const who = n.ref(Number(r.agent))
      kind = 'you'
      text = `${n.agentName(Number(r.agent))} ждёт вас в своём чате: ${r.text}`
      go = who ? `agents/${who}` : 'agents'
    } else if (e.kind === 'message') {
      const m = M.get(Number(r.message))
      if (!m) continue
      kind = 'talk'
      text = `${n.agentName(m.from_agent_id)} возражает: ${firstLine(m.body, 140)}`
      go = `feed/${m.thread_id}`
    }
    if (kind) out.push({ id: e.id, system: n.slug(e.system_id), at: e.at.toISOString(), kind, text, go })
  }
  // По времени события, а при равном времени — по порядку записи.
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id)
}
