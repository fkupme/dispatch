import { type Q, q, one, tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Ctx, HubError, agentByName, need, requireAgent } from './core'

const STATUSES = ['PENDING', 'READY', 'RUNNING', 'BLOCKED', 'REVIEW', 'ACCEPTED', 'STALE']

interface Task {
  id: number
  key: string
  title: string
  status: string
  owner_id: number | null
}

async function taskByKey(c: Q, systemId: number, key: string, lock = false): Promise<Task> {
  const t = await c.one<Task>(`select * from tasks where system_id = $1 and key = $2${lock ? ' for update' : ''}`, [systemId, key])
  if (!t) throw new HubError(404, `Нет задачи ${key}.`)
  return t
}

export async function create(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  const b = ctx.body ?? {}
  const title = need(b.title, 'название задачи')
  return tx(async (c) => {
    const owner = b.owner ? await agentByName(ctx.sys.id, String(b.owner), c) : null
    let key = b.key ? String(b.key).trim() : ''
    if (!key) {
      const n = await c.one<{ n: number }>('select count(*)::int + 1 as n from tasks where system_id = $1', [ctx.sys.id])
      key = `T-${n!.n}`
    }
    if (await c.one('select 1 from tasks where system_id = $1 and key = $2', [ctx.sys.id, key])) {
      throw new HubError(409, `Задача ${key} уже есть. Выбери другой ключ.`)
    }
    const task = await c.one<Task>(
      `insert into tasks (system_id, key, title, goal, owner_id, created_by) values ($1, $2, $3, $4, $5, $6) returning *`,
      [ctx.sys.id, key, title, String(b.goal ?? ''), owner?.id ?? null, agent.id],
    )
    for (const dep of (b.deps ?? []) as string[]) await addDep(c, ctx.sys.id, task!, dep)
    for (const check of (b.checks ?? []) as Array<string | { title: string; required?: boolean; independent?: boolean }>) {
      const ch = typeof check === 'string' ? { title: check } : check
      await c.q('insert into task_checks (task_id, title, required, independent) values ($1, $2, $3, $4)', [
        task!.id,
        need(ch.title, 'название проверки'),
        ch.required ?? true,
        ch.independent ?? false,
      ])
    }
    await c.q('insert into task_log (task_id, agent_id, to_status, note) values ($1, $2, $3, $4)', [task!.id, agent.id, 'PENDING', 'создана'])
    await emit(ctx.sys.id, 'task', { task: task!.id, key, status: 'PENDING' }, c)
    return { key, id: task!.id }
  })
}

async function addDep(c: Q, systemId: number, task: Task, depKey: string): Promise<void> {
  const dep = await taskByKey(c, systemId, depKey)
  if (dep.id === task.id) throw new HubError(400, 'Задача не может зависеть от самой себя.')
  // Зависимости образуют граф без циклов: если от нашей задачи уже можно дойти до dep в обратную
  // сторону, новая связь замкнёт цикл.
  const cycle = await c.one(
    `with recursive up(id) as (
       select depends_on_id from task_deps where task_id = $1
       union
       select d.depends_on_id from task_deps d join up on d.task_id = up.id
     ) select 1 from up where id = $2`,
    [dep.id, task.id],
  )
  if (cycle) throw new HubError(409, `Связь замкнёт цикл: ${depKey} уже зависит от ${task.key}. Две задачи не могут ждать друг друга.`)
  await c.q('insert into task_deps (task_id, depends_on_id) values ($1, $2) on conflict do nothing', [task.id, dep.id])
}

export async function dep(ctx: Ctx) {
  await requireAgent(ctx)
  return tx(async (c) => {
    const task = await taskByKey(c, ctx.sys.id, ctx.params.key!, true)
    await addDep(c, ctx.sys.id, task, need(ctx.body?.on, 'ключ задачи, от которой зависим'))
    await emit(ctx.sys.id, 'task', { task: task.id, key: task.key, status: task.status }, c)
    return { key: task.key, depends_on: ctx.body.on }
  })
}

/** Смена состояния с проверкой условий перехода. */
export async function setStatus(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  const b = ctx.body ?? {}
  const to = String(b.status ?? '').toUpperCase()
  if (!STATUSES.includes(to)) throw new HubError(400, `Неизвестное состояние «${b.status}». Есть: ${STATUSES.join(', ')}.`)
  return tx(async (c) => {
    const task = await taskByKey(c, ctx.sys.id, ctx.params.key!, true)
    const set: Record<string, unknown> = { status: to, blocked_reason: null, blocked_on_id: null }

    // Ответственного можно назначить при любом состоянии: задачу заводят раньше, чем появляется агент.
    if (b.owner) set.owner_id = (await agentByName(ctx.sys.id, String(b.owner), c)).id

    if (to === 'RUNNING') {
      if (!b.owner && !task.owner_id) set.owner_id = agent.id
      const open = await c.q<{ key: string; status: string }>(
        `select t.key, t.status from task_deps d join tasks t on t.id = d.depends_on_id
          where d.task_id = $1 and t.status <> 'ACCEPTED'`,
        [task.id],
      )
      if (open.length) {
        throw new HubError(409, `Задачу нельзя начать: не приняты зависимости ${open.map((o) => `${o.key} (${o.status})`).join(', ')}.`)
      }
    }
    if (to === 'BLOCKED') {
      set.blocked_reason = need(b.reason, 'причина блокировки (--reason)')
      set.blocked_on_id = (await agentByName(ctx.sys.id, need(b.on, 'кого ждём (--on)'), c)).id
    }
    if (to === 'ACCEPTED') {
      const bad = await c.q<{ title: string; state: string; evidence: string | null }>(
        `select title, state, evidence from task_checks
          where task_id = $1 and required and (state <> 'passed' or coalesce(evidence, '') = '')`,
        [task.id],
      )
      if (bad.length) {
        throw new HubError(
          409,
          `Задачу нельзя принять. Обязательные проверки без отметки «пройдено» с доказательством: ${bad.map((x) => `«${x.title}»`).join(', ')}.`,
        )
      }
      set.accepted_at = new Date()
    }
    if (to === 'STALE') need(b.note, 'что изменилось (--note)')

    const cols = Object.keys(set)
    await c.q(
      `update tasks set ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1`,
      [task.id, ...cols.map((k) => set[k])],
    )
    await c.q('insert into task_log (task_id, agent_id, from_status, to_status, note) values ($1, $2, $3, $4, $5)', [
      task.id,
      agent.id,
      task.status,
      to,
      b.note ?? b.reason ?? null,
    ])
    await emit(ctx.sys.id, 'task', { task: task.id, key: task.key, status: to, from: task.status }, c)
    return { key: task.key, status: to }
  })
}

export async function addCheck(ctx: Ctx) {
  await requireAgent(ctx)
  const b = ctx.body ?? {}
  return tx(async (c) => {
    const task = await taskByKey(c, ctx.sys.id, ctx.params.key!)
    const row = await c.one<{ id: number }>(
      'insert into task_checks (task_id, title, required, independent) values ($1, $2, $3, $4) returning id',
      [task.id, need(b.title, 'название проверки'), b.required ?? true, b.independent ?? false],
    )
    await emit(ctx.sys.id, 'task', { task: task.id, key: task.key, status: task.status }, c)
    return { key: task.key, check: row!.id }
  })
}

/** Отметка проверки. Пройденной проверке нужно доказательство. */
export async function markCheck(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  const b = ctx.body ?? {}
  const state = String(b.state ?? '')
  if (!['passed', 'failed', 'open'].includes(state)) throw new HubError(400, 'Состояние проверки: passed, failed или open.')
  return tx(async (c) => {
    const task = await taskByKey(c, ctx.sys.id, ctx.params.key!)
    const check = await c.one<{ id: number; title: string; independent: boolean }>(
      'select id, title, independent from task_checks where id = $1 and task_id = $2',
      [Number(ctx.params.check), task.id],
    )
    if (!check) throw new HubError(404, `У задачи ${task.key} нет проверки ${ctx.params.check}.`)
    if (check.independent && task.owner_id === agent.id) {
      throw new HubError(403, `Проверку «${check.title}» назначили независимой: ответственный за задачу отметить её не может.`)
    }
    const evidence = state === 'passed' ? need(b.evidence, 'доказательство (--evidence): коммит, сборка, снимок, отчёт') : (b.evidence ?? null)
    await c.q('update task_checks set state = $2, evidence = $3, checked_by = $4, checked_at = now() where id = $1', [
      check.id,
      state,
      evidence,
      agent.id,
    ])
    await emit(ctx.sys.id, 'task', { task: task.id, key: task.key, status: task.status, check: check.id, check_state: state }, c)
    return { key: task.key, check: check.id, state }
  })
}

/** Выпуск: отмечает принятые задачи выпущенными. */
export async function release(ctx: Ctx) {
  await requireAgent(ctx)
  const b = ctx.body ?? {}
  const label = need(b.label, 'название выпуска')
  const keys = (b.tasks ?? []) as string[]
  if (!keys.length) throw new HubError(400, 'Перечисли задачи, которые вошли в выпуск.')
  return tx(async (c) => {
    const rows = await c.q<{ key: string; status: string }>('select key, status from tasks where system_id = $1 and key = any($2)', [
      ctx.sys.id,
      keys,
    ])
    const missing = keys.filter((k) => !rows.some((r) => r.key === k))
    if (missing.length) throw new HubError(404, `Нет задач: ${missing.join(', ')}.`)
    const notAccepted = rows.filter((r) => r.status !== 'ACCEPTED')
    if (notAccepted.length) {
      throw new HubError(409, `В выпуск идут только принятые задачи. Не приняты: ${notAccepted.map((r) => `${r.key} (${r.status})`).join(', ')}.`)
    }
    await c.q('update tasks set released_at = now(), release_label = $3, updated_at = now() where system_id = $1 and key = any($2)', [
      ctx.sys.id,
      keys,
      label,
    ])
    await emit(ctx.sys.id, 'release', { label, tasks: keys }, c)
    return { released: keys, label }
  })
}

export async function list(ctx: Ctx) {
  return taskList(ctx.sys.id, ctx.query.status)
}

export async function taskList(systemId: number, status?: string) {
  return q(
    `select t.key, t.title, t.status, o.name as owner, t.blocked_reason, b.name as blocked_on,
            t.updated_at, t.accepted_at, t.released_at, t.release_label,
            coalesce((select json_agg(d.key order by d.key) from task_deps x join tasks d on d.id = x.depends_on_id where x.task_id = t.id), '[]') as deps,
            (select count(*) from task_checks c where c.task_id = t.id and c.required) as checks_required,
            (select count(*) from task_checks c where c.task_id = t.id and c.required and c.state = 'passed') as checks_passed
       from tasks t left join agents o on o.id = t.owner_id left join agents b on b.id = t.blocked_on_id
      where t.system_id = $1 and ($2::text is null or t.status = upper($2))
      order by t.updated_at desc`,
    [systemId, status ?? null],
  )
}

export async function show(ctx: Ctx) {
  const task = await one<any>(
    `select t.*, o.name as owner, b.name as blocked_on from tasks t
       left join agents o on o.id = t.owner_id left join agents b on b.id = t.blocked_on_id
      where t.system_id = $1 and t.key = $2`,
    [ctx.sys.id, ctx.params.key],
  )
  if (!task) throw new HubError(404, `Нет задачи ${ctx.params.key}.`)
  const [checks, deps, log] = await Promise.all([
    q(
      `select c.id, c.title, c.required, c.independent, c.state, c.evidence, a.name as checked_by, c.checked_at
         from task_checks c left join agents a on a.id = c.checked_by where c.task_id = $1 order by c.id`,
      [task.id],
    ),
    q('select d.key, d.title, d.status from task_deps x join tasks d on d.id = x.depends_on_id where x.task_id = $1 order by d.key', [task.id]),
    q(
      `select l.at, a.name as by, l.from_status, l.to_status, l.note from task_log l
         left join agents a on a.id = l.agent_id where l.task_id = $1 order by l.id desc limit 20`,
      [task.id],
    ),
  ])
  return { task, checks, deps, log }
}
