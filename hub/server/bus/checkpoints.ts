import { q, one, tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Agent, type Ctx, type Incarnation, type Sys, HubError, agentByName, need, requireAgent, setting } from './core'
import { endOwnerWait } from './waits'

// Контрольные точки: агент сам записывает, что сделано, что открыто и какой следующий шаг.
// Хаб возвращает ему эту запись после сжатия контекста и новому воплощению после пересоздания.
// Точки не перезаписываются: каждая запись добавляется, действует последняя.

interface Point {
  id: number
  agent_id: number
  incarnation_id: number | null
  done: string
  open: string | null
  next: string
  refs: string | null
  rules: string[]
  created_at: Date
  agent_name: string
  task_key: string | null
  task_status: string | null
  task_owner_id: number | null
}

const POINT = `select c.*, a.name as agent_name, t.key as task_key, t.status as task_status, t.owner_id as task_owner_id
  from checkpoints c join agents a on a.id = c.agent_id left join tasks t on t.id = c.task_id`

/** Поле из файла может быть списком строк: складываем его в текст построчно. */
function asText(v: unknown, name: string): string | null {
  if (v === undefined || v === null) return null
  const parts = Array.isArray(v) ? v : [v]
  if (parts.some((p) => typeof p !== 'string')) throw new HubError(400, `Поле «${name}» — строка или список строк.`)
  return (parts as string[]).join('\n').trim() || null
}

export async function create(ctx: Ctx) {
  const { agent, inc } = await requireAgent(ctx)
  const b = ctx.body ?? {}
  const done = need(asText(b.done, 'done'), 'что сделано (--done)')
  const next = need(asText(b.next, 'next'), 'следующий шаг (--next)')
  const open = asText(b.open, 'open')
  const refs = asText(b.refs, 'refs')
  const rawRules = b.rules === undefined || b.rules === null ? [] : Array.isArray(b.rules) ? b.rules : [b.rules]
  const rules = rawRules.map((r: unknown) => asText(r, 'rules')).filter(Boolean) as string[]

  return tx(async (c) => {
    const task = b.task
      ? await c.one<{ id: number; key: string }>('select id, key from tasks where system_id = $1 and key = $2', [ctx.sys.id, String(b.task).trim()])
      : null
    if (b.task && !task) throw new HubError(404, `Нет задачи ${b.task}. Проверь ключ: hub task list.`)
    const prev = await c.one<{ rules: string[] }>(
      'select rules from checkpoints where agent_id = $1 and task_id is not distinct from $2::int order by id desc limit 1',
      [agent.id, task?.id ?? null],
    )
    const row = await c.one<{ id: number }>(
      `insert into checkpoints (system_id, agent_id, incarnation_id, task_id, done, open, next, refs, rules)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [ctx.sys.id, agent.id, inc.id, task?.id ?? null, done, open, next, refs, rules],
    )
    await emit(ctx.sys.id, 'checkpoint', { checkpoint: row!.id, agent: agent.id, incarnation: inc.id, task: task?.key ?? null }, c)
    // Действует последняя точка: правило, которое в неё не попало, после сжатия уже не вернётся.
    const lost = (prev?.rules ?? []).filter((r) => !rules.includes(r))
    return { id: row!.id, task: task?.key ?? null, lost_rules: lost, wait_cleared: await endOwnerWait(ctx.sys.id, agent.id, c) }
  })
}

/** Последняя точка: своя или названного агента, по задаче или любая. С id — именно эта точка. */
export async function show(ctx: Ctx) {
  const { agent: me } = await requireAgent(ctx)
  const key = ctx.query.task?.trim() || null
  if (ctx.query.id) {
    const id = Number(ctx.query.id)
    const p = Number.isSafeInteger(id) ? await one<Point>(`${POINT} where c.system_id = $1 and c.id = $2`, [ctx.sys.id, id]) : null
    if (!p) throw new HubError(404, `Нет контрольной точки #${ctx.query.id}.`)
    return { text: render(p, { who: p.agent_name }) }
  }
  if (key && !(await one('select 1 from tasks where system_id = $1 and key = $2', [ctx.sys.id, key]))) {
    throw new HubError(404, `Нет задачи ${key}. Проверь ключ: hub task list.`)
  }
  const name = ctx.query.agent?.trim()
  // Точки закрытого агента тоже нужны: по ним подхватывают его работу.
  const target = name
    ? ((await one<Agent>('select * from agents where system_id = $1 and lower(name) = lower($2) order by status limit 1', [ctx.sys.id, name])) ??
      (await agentByName(ctx.sys.id, name)))
    : me
  const p = await one<Point>(`${POINT} where c.agent_id = $1 and ($2::text is null or t.key = $2) order by c.id desc limit 1`, [target.id, key])
  if (p) return { text: render(p, { who: p.agent_name }) }

  const where = key ? ` по задаче ${key}` : ''
  const others = key
    ? await q<{ name: string }>(
        `select distinct a.name from checkpoints c join agents a on a.id = c.agent_id join tasks t on t.id = c.task_id
          where c.system_id = $1 and t.key = $2 order by a.name`,
        [ctx.sys.id, key],
      )
    : []
  const hint = others.length ? ` Есть у: ${others.map((o) => o.name).join(', ')}. Посмотреть: hub checkpoint show --agent "${others[0]!.name}" --task ${key}.` : ''
  throw new HubError(404, `${target.id === me.id ? 'У тебя' : `У агента ${target.name}`} нет контрольных точек${where}.${hint}`)
}

// ---------- карточка состояния ----------

// Меньше этого на точку не выделяем: от неё остались бы одни подписи.
const MIN_POINT = 350

/**
 * Точки для карточки состояния: последняя по каждой незаконченной задаче агента, последняя без задачи
 * и самая последняя из всех, даже если её задача уже закрыта или перешла к другому.
 */
export async function cardPoints(inc: Incarnation, budget: number): Promise<string[]> {
  const points = await q<Point>(
    `with last as (select distinct on (task_id) id from checkpoints where agent_id = $1 order by task_id, id desc)
     ${POINT}
      where c.id in (select id from last)
        and (c.task_id is null or (t.owner_id = $1 and t.status not in ('ACCEPTED', 'STALE')) or c.id = (select max(id) from last))
      order by c.id desc`,
    [inc.agent_id],
  )
  if (!points.length) return []
  const head = 'Твои контрольные точки, продолжай с них:'
  const shown = points.slice(0, Math.max(1, Math.floor((budget - 300) / MIN_POINT)))
  const rest = points.slice(shown.length)
  const more = rest.length
    ? `Ещё точки (hub checkpoint show <номер>): ${rest.slice(0, 8).map((p) => `#${p.id} ${(p.task_key ?? 'без задачи').slice(0, 20)}`).join(', ')}${rest.length > 8 ? ' и другие' : ''}.`
    : ''
  const room = budget - head.length - more.length - shown.length - 2
  const shares = fairShares(shown.map((p) => render(p, { inc }).length), room)
  return [head, ...shown.map((p, i) => render(p, { inc, budget: shares[i] })), more].filter(Boolean)
}

/** Делит место поровну; что коротким не понадобилось, достаётся длинным. */
function fairShares(sizes: number[], total: number): number[] {
  const out = sizes.map(() => 0)
  let left = Math.max(0, total)
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[a]! - sizes[b]!)
  order.forEach((i, n) => {
    out[i] = Math.min(sizes[i]!, Math.floor(left / (order.length - n)))
    left -= out[i]!
  })
  return out
}

/** Обрезка по знакам, которая не оставляет половину составного знака. */
const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1)).replace(/[\uD800-\uDBFF]$/, '')}…`)

function render(p: Point, o: { who?: string; inc?: Incarnation; budget?: number }): string {
  const title = [`${o.who ? `${o.who}, к` : 'К'}онтрольная точка #${p.id}`]
  if (p.task_key) {
    const closed = p.task_status === 'ACCEPTED' || p.task_status === 'STALE'
    title.push(`задача ${p.task_key}${closed ? ` (уже ${p.task_status})` : o.inc && p.task_owner_id !== p.agent_id ? ' (ведёшь не ты)' : ''}`)
  } else title.push('без задачи')
  title.push(`записана ${new Date(p.created_at).toISOString().slice(0, 16).replace('T', ' ')} UTC, ${ago(p.created_at)}`)
  if (o.inc && p.incarnation_id !== o.inc.id) title.push('записало прежнее воплощение')
  const head = title.join(' · ')
  // Порядок важен: если места совсем мало, поля отбрасываются с конца.
  const items: Array<[string, string]> = [['Сделано', p.done]]
  if (p.open) items.push(['Открыто', p.open])
  items.push(['Следующий шаг', p.next], ...p.rules.map((r): [string, string] => ['Правило', r]))
  if (p.refs) items.push(['Ссылки', p.refs])
  const lines = (list: Array<[string, string]>) => list.map(([label, text]) => `${label}: ${text}`)
  const full = [head, ...lines(items)].join('\n')
  if (o.budget === undefined || full.length <= o.budget) return full

  const tail = `[обрезано, полный текст: hub checkpoint show ${p.id}]`
  const room = () => o.budget! - head.length - tail.length - 1 - items.reduce((n, [label]) => n + label.length + 3, 0)
  while (items.length > 3 && room() < items.length * 40) items.pop()
  const shares = fairShares(items.map(([, text]) => text.length), room())
  return [head, ...lines(items.map(([label, text], i) => [label, cut(text, shares[i]!)])), tail].join('\n')
}

function ago(at: Date): string {
  const min = Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 60_000))
  if (min < 60) return `${min} мин назад`
  if (min < 48 * 60) return `${Math.round(min / 60)} ч назад`
  return `${Math.round(min / 1440)} дн. назад`
}

// ---------- напоминание ----------

/**
 * Напоминание записать точку: у агента есть задача в работе, а последняя точка старше порога или её нет.
 * Отметка о напоминании ставится тем же запросом, поэтому одновременные хуки не напомнят дважды.
 */
export async function reminder(sys: Sys, inc: Incarnation): Promise<string | null> {
  if (!inc.agent_id) return null
  const due = await one<{ key: string; last_at: Date | null }>(
    `update agents a set checkpoint_reminded_at = now()
      where a.id = $1 and a.kind not in ('service', 'owner') and a.status = 'active'
        and (a.checkpoint_reminded_at is null or a.checkpoint_reminded_at <= now() - make_interval(secs => $2::float8))
        and exists (select 1 from tasks t where t.owner_id = a.id and t.status = 'RUNNING')
        and not exists (select 1 from checkpoints c where c.agent_id = a.id and c.created_at > now() - make_interval(secs => $2::float8))
      returning (select t.key from tasks t where t.owner_id = a.id and t.status = 'RUNNING' order by t.updated_at desc limit 1) as key,
                (select max(c.created_at) from checkpoints c where c.agent_id = a.id) as last_at`,
    [inc.agent_id, setting(sys, 'checkpoint_remind_min') * 60],
  )
  if (!due) return null
  const state = due.last_at ? `последняя контрольная точка записана ${ago(due.last_at)}` : 'контрольной точки ещё нет'
  return [
    `[Хаб] Задача ${due.key} в работе, ${state}. Запиши точку: после сжатия контекста хаб вернёт тебе именно её.`,
    `hub checkpoint --task ${due.key} --done "что сделано" --next "следующий шаг" [--open "что не решено"] [--refs "коммиты, ветки, файлы"] [--rule "правило и его источник"]`,
  ].join('\n')
}
