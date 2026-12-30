import { type Q, q, tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Agent, type Ctx, type Sys, HubError, charterSections, need, ownerOf, requireAgent, setting } from './core'
import { createCard, decideIn, undoIfPending, withdrawIn } from './decisions'
import { ringTick } from './delivery'
import { postIn } from './messages'

// Журнал допущений. Агент записывает каждое допущение и называет разделы, которые придётся трогать,
// если оно не подтвердится. Насколько это серьёзно, решает не агент, а сервер по порогам устава.

type Depth = 'touch' | 'edit' | 'rework'
export interface Touch {
  section: string
  depth: Depth
}
type Level = 'record' | 'inform' | 'approve'
/** О чём допущение: product — о продукте и его разделах; work — о составе команды, порядке работы, инструментах. */
type About = 'product' | 'work'

const DEPTHS: Depth[] = ['touch', 'edit', 'rework']
const DEPTH_WORD: Record<Depth, string> = { touch: 'заденет', edit: 'придётся править', rework: 'придётся переписать' }

/** Разделы словами. Пусто только у допущения об организации работы: оно разделов не задевает. */
export const touchList = (touches: Touch[]): string =>
  touches.length ? touches.map((t) => `${t.section} (${DEPTH_WORD[t.depth]})`).join(', ') : 'только организация работы'

function normalizeTouches(sys: Sys, raw: unknown): Touch[] {
  const list = Array.isArray(raw) ? raw : []
  if (!list.length) {
    throw new HubError(400, 'Назови хотя бы один раздел, который придётся трогать, если допущение не подтвердится: --touch "<раздел>:<touch|edit|rework>". Допущение о составе команды, порядке работы или инструментах разделов не задевает: --about work.')
  }
  const allowed = charterSections(sys)
  const best = new Map<string, Touch>()
  for (const item of list) {
    let section: string
    let depth: string
    if (typeof item === 'string') {
      const at = item.lastIndexOf(':')
      section = at < 0 ? item : item.slice(0, at)
      depth = at < 0 ? '' : item.slice(at + 1)
    } else {
      section = String(item?.section ?? '')
      depth = String(item?.depth ?? '')
    }
    section = section.trim()
    depth = depth.trim().toLowerCase()
    if (!section) throw new HubError(400, 'У раздела нет названия. Формат: --touch "<раздел>:<touch|edit|rework>".')
    if (!DEPTHS.includes(depth as Depth)) {
      throw new HubError(400, `У раздела «${section}» глубина «${depth || 'не указана'}». Есть: touch (заденет), edit (придётся править), rework (придётся переписать).`)
    }
    if (allowed.length) {
      const known = allowed.find((s) => s.toLowerCase() === section.toLowerCase())
      if (!known) throw new HubError(400, `Раздела «${section}» нет в уставе. Допустимые разделы: ${allowed.join(', ')}. Выбери из них.`)
      section = known
    }
    // Раздел назван дважды: считаем самую глубокую отметку.
    const prev = best.get(section.toLowerCase())
    if (!prev || DEPTHS.indexOf(depth as Depth) > DEPTHS.indexOf(prev.depth)) best.set(section.toLowerCase(), { section, depth: depth as Depth })
  }
  return [...best.values()]
}

function normalizeAbout(raw: unknown, touches: unknown): About {
  const about = String(raw ?? 'product')
  if (about !== 'product' && about !== 'work') {
    throw new HubError(400, `Неизвестно, о чём допущение: «${about}». Есть: product (о продукте, с разделами) и work (об организации работы, без разделов).`)
  }
  if (about === 'work' && Array.isArray(touches) && touches.length) {
    throw new HubError(400, 'Допущение об организации работы разделов не задевает: убери --touch. Если разделы продукта всё же придётся трогать, убери --about work.')
  }
  return about
}

/** Ступень допущения и причина, по которой она такая. */
function levelOf(sys: Sys, about: About, touches: Touch[]): { level: Level; why: string } {
  if (about === 'work') return { level: 'record', why: 'об организации работы' }
  const threshold = setting(sys, 'assume_approve_edits')
  const rework = touches.filter((t) => t.depth === 'rework')
  const edits = touches.filter((t) => t.depth === 'edit')
  if (rework.length) return { level: 'approve', why: `переписывать придётся: ${rework.map((t) => t.section).join(', ')}` }
  if (edits.length >= threshold) return { level: 'approve', why: `править придётся разделов: ${edits.length}, порог устава ${threshold}` }
  if (edits.length) return { level: 'inform', why: `править придётся: ${edits.map((t) => t.section).join(', ')}` }
  return { level: 'record', why: 'разделы только задеты' }
}

/** Подсказка о возможном дубле: сколько других открытых допущений задевают те же разделы. Тексты не сравниваем. */
async function similarHint(c: Q, sys: Sys, id: number, about: About, touches: Touch[]): Promise<string> {
  const sections = touches.map((t) => t.section)
  const row = await c.one<{ n: number }>(
    `select count(*)::int as n from assumptions s
      where s.system_id = $1 and s.id <> $2 and s.status = 'open' and s.about = $3 and ($3 = 'work' or ${TOUCHES_ANY('$4')})`,
    [sys.id, id, about, sections],
  )
  const what = about === 'work' ? 'об организации работы' : `по тем же разделам (${sections.join(', ')})`
  if (!row!.n) return `Других открытых допущений ${what} нет.`
  const filter = about === 'work' ? '--about work' : sections.map((s) => `--section "${s}"`).join(' ')
  return `Других открытых допущений ${what}: ${row!.n}. Проверь, нет ли среди них такого же: hub assumptions --status open ${filter}`
}

/** Условие SQL: допущение s задевает хотя бы один раздел из списка. */
const TOUCHES_ANY = (list: string): string =>
  `exists (select 1 from jsonb_array_elements(s.touches) x where lower(x->>'section') in (select lower(v) from unnest(${list}::text[]) v))`

export async function create(ctx: Ctx) {
  const { agent, inc } = await requireAgent(ctx)
  const b = ctx.body ?? {}
  const text = need(b.text, 'что допустил')
  const about = normalizeAbout(b.about, b.touches)
  const touches = about === 'work' ? [] : normalizeTouches(ctx.sys, b.touches)
  const { level, why } = levelOf(ctx.sys, about, touches)

  return tx(async (c) => {
    const task = b.task
      ? await c.one<{ id: number; key: string }>('select id, key from tasks where system_id = $1 and key = $2', [ctx.sys.id, String(b.task)])
      : null
    if (b.task && !task) throw new HubError(404, `Нет задачи ${b.task}. Проверь ключ: hub task list.`)
    const row = await c.one<{ id: number }>(
      'insert into assumptions (system_id, agent_id, task_id, text, touches, level, about) values ($1, $2, $3, $4, $5, $6, $7) returning id',
      [ctx.sys.id, agent.id, task?.id ?? null, text, JSON.stringify(touches), level, about],
    )
    const id = row!.id
    const oneLine = text.replace(/\s+/g, ' ')
    const short = oneLine.length > 70 ? `${oneLine.slice(0, 69)}…` : oneLine
    let decision: string | null = null
    let message: number | null = null
    let say = `Допущение #${id} записано. Ступень «записать» (${why}): продолжай работу.`

    if (level === 'inform') {
      const owner = await ownerOf(ctx.sys.id, c)
      const sent = await postIn(c, ctx.sys, agent, inc.id, {
        to: [owner.name],
        task: task?.key,
        title: `Допущение: ${short}`,
        type: 'note',
        text: `Сделал: ${text}\nРешение принял сам. Если допущение не подтвердится: ${touchList(touches)}.`,
      })
      message = sent.id
      await c.q('update assumptions set message_id = $2 where id = $1', [id, message])
      say = `Допущение #${id} записано. Ступень «сообщить» (${why}): владельцу ушло сообщение #${message}. Продолжай работу.`
    }

    if (level === 'approve') {
      const card = await createCard(c, ctx.sys, agent, {
        kind: 'yes',
        action: 'assumption',
        yes_label: 'Подтвердить',
        question: `Подтвердить допущение: ${text}`,
        short,
        context: `Если допущение не подтвердится: ${touchList(touches)}.`,
        if_silent: `${agent.name} ждёт и не начинает${task ? ` работу по ${task.key}` : ''}.`,
        task: task?.key,
        blocks: task ? [{ task: task.key, note: 'Продолжит по этому допущению' }] : [],
      })
      decision = card.key
      await c.q('update assumptions set decision_id = $2 where id = $1', [id, card.id])
      say = `Допущение #${id} записано. Ступень «ждать подтверждения» (${why}): создана карточка ${card.key}. Жди подтверждения владельца, не начинай. Ответ придёт сообщением.`
    }

    await emit(ctx.sys.id, 'assumption', { assumption: id, level, agent: agent.id, task: task?.key ?? null }, c)
    return { id, level, decision, message, text: `${say}\n${await similarHint(c, ctx.sys, id, about, touches)}` }
  })
}

/**
 * Отзыв допущения, записанного по ошибке: дубль, вопрос уже ждёт в карточке, противоречие принятому.
 * Отзывает автор или оркестратор, пока владелец допущение не разобрал. Запись остаётся в журнале с причиной,
 * её карточка закрывается, сообщение владельцу помечается отменённым. Нового сообщения владельцу не шлём.
 */
export async function withdraw(ctx: Ctx) {
  const { agent, inc } = await requireAgent(ctx)
  const id = Number(ctx.params.id)
  const reason = need(ctx.body?.reason, 'почему отзываешь')
  const result = await tx(async (c) => {
    // Карточку берём под замок раньше допущения, в том же порядке, что и ответ владельца по ней.
    await c.q('select id from decisions where id = (select decision_id from assumptions where id = $1 and system_id = $2) for update', [id, ctx.sys.id])
    const row = await c.one<{
      status: 'open' | 'ok' | 'redo' | 'withdrawn'
      text: string
      agent_id: number | null
      message_id: number | null
      withdraw_reason: string | null
      agent: string | null
      agent_active: boolean | null
      task: string | null
      redo_task: string | null
      decision: string | null
      decision_status: string | null
    }>(
      `select s.status, s.text, s.agent_id, s.message_id, s.withdraw_reason, a.name as agent, (a.status = 'active') as agent_active,
              t.key as task, r.key as redo_task, d.key as decision, d.status as decision_status
         from assumptions s left join agents a on a.id = s.agent_id left join tasks t on t.id = s.task_id
         left join tasks r on r.id = s.redo_task_id left join decisions d on d.id = s.decision_id
        where s.id = $1 and s.system_id = $2 for update of s`,
      [id, ctx.sys.id],
    )
    if (!row) throw new HubError(404, `Нет допущения #${id}. Номера смотри в журнале: hub assumptions.`)
    if (row.agent_id !== agent.id && agent.kind !== 'orchestrator') {
      throw new HubError(403, `Отозвать допущение #${id} может его автор${row.agent ? ` (${row.agent})` : ''} или оркестратор. Напиши им, если запись ошибочная.`)
    }
    if (row.status === 'withdrawn') throw new HubError(409, `Допущение #${id} уже отозвано: ${row.withdraw_reason}`)
    if (row.status !== 'open') {
      const verdict = row.status === 'ok' ? 'принял' : `отправил на переделку${row.redo_task ? ` (задача ${row.redo_task})` : ''}`
      throw new HubError(409, `Допущение #${id} владелец уже разобрал: ${verdict}. Отозвать можно только неразобранное.`)
    }
    if (row.decision && row.decision_status !== 'open') {
      throw new HubError(409, `По карточке ${row.decision} допущения #${id} владелец уже ответил (${row.decision_status}). Отозвать его нельзя: действуй по ответу владельца.`)
    }

    const said = [`Допущение #${id} отозвано. В журнале оно останется с пометкой и причиной.`]
    if (row.decision) {
      await withdrawIn(c, ctx.sys, row.decision, reason)
      said.push(`Карточка ${row.decision} закрыта, владельца больше не ждёт.`)
    }
    if (row.message_id) {
      await c.q('update messages set cancelled_at = coalesce(cancelled_at, now()) where id = $1', [row.message_id])
      await c.q("update deliveries set state = 'cancelled' where message_id = $1 and state = 'pending'", [row.message_id])
      await emit(ctx.sys.id, 'cancelled', { message: row.message_id }, c)
      said.push(`Сообщение #${row.message_id} владельцу помечено отменённым.`)
    }
    await c.q("update assumptions set status = 'withdrawn', withdrawn_at = now(), withdrawn_by = $2, withdraw_reason = $3 where id = $1", [
      id,
      agent.id,
      reason,
    ])
    // Чужое допущение: автор работает по нему или ждёт ответа владельца, поэтому узнаёт об отзыве сообщением.
    if (row.agent && row.agent_active && row.agent_id !== agent.id) {
      await postIn(c, ctx.sys, agent, inc.id, {
        to: [row.agent],
        task: row.task ?? undefined,
        title: `Отзыв допущения #${id}`,
        type: 'note',
        text: `Твоё допущение #${id} отозвано: «${row.text}». Причина: ${reason}${row.decision ? `\nКарточка ${row.decision} закрыта, ответа владельца по ней не будет.` : ''}`,
      })
      said.push(`Автор (${row.agent}) получит сообщение.`)
    }
    await emit(ctx.sys.id, 'assumption_withdrawn', { assumption: id, by: agent.id }, c)
    return { id, decision: row.decision, message: row.message_id, text: said.join(' ') }
  })
  await ringTick(ctx.sys).catch(() => {})
  return result
}

export async function list(ctx: Ctx) {
  await requireAgent(ctx)
  // Разделы приходят по одному на строку: в названии раздела может быть запятая.
  const sections = (ctx.query.section ?? '').split('\n').map((s) => s.trim()).filter(Boolean)
  return q(
    `select s.id, s.text, s.touches, s.level, s.status, s.about, s.created_at, s.withdraw_reason, w.name as withdrawn_by, a.name as agent, t.key as task, d.key as decision, r.key as redo_task
       from assumptions s left join agents a on a.id = s.agent_id left join tasks t on t.id = s.task_id
       left join decisions d on d.id = s.decision_id left join tasks r on r.id = s.redo_task_id
       left join agents w on w.id = s.withdrawn_by
      where s.system_id = $1 and ($2::text is null or s.status = $2) and ($3::text is null or s.about = $3)
        and (cardinality($4::text[]) = 0 or ${TOUCHES_ANY('$4')})
      order by s.id desc limit 100`,
    [ctx.sys.id, ctx.query.status ?? null, ctx.query.about ?? null, sections],
  )
}

interface RedoItem {
  id: number
  text: string
  touches: Touch[]
  agent: string | null
  agent_active: boolean | null
  task: string | null
}

const redoTitle = (items: RedoItem[]): string =>
  items.length === 1 ? `Переделка: ${items[0]!.text.replace(/\s+/g, ' ').slice(0, 70)}` : `Переделка по допущениям: ${items.length}`

function redoGoal(items: RedoItem[], note: string | null): string {
  const lines = items.map(
    (r, i) =>
      `${i + 1}. Допущение #${r.id}${r.agent ? `, ${r.agent}` : ''}${r.task ? `, задача ${r.task}` : ''}: ${r.text} Заденет: ${touchList(r.touches)}.`,
  )
  return ['Владелец не принял допущения и отправил их на переделку:', ...lines, ...(note ? [`Комментарий владельца: ${note}`] : [])].join('\n')
}

/** Одно сообщение о переделке оркестраторам и авторам допущений. Возвращает его номер. */
async function announceRedo(c: Q, sys: Sys, owner: Agent, taskKey: string, items: RedoItem[], note: string | null): Promise<number> {
  const orchestrators = await c.q<{ name: string }>("select name from agents where system_id = $1 and kind = 'orchestrator' and status = 'active'", [sys.id])
  const to = [...new Set([...orchestrators.map((o) => o.name), ...items.filter((r) => r.agent && r.agent_active).map((r) => r.agent!)])]
  const sent = await postIn(c, sys, owner, null, {
    to: to.length ? to : undefined,
    task: taskKey,
    type: 'note',
    text: `Допущения отправлены на переделку: ${items.map((r) => `#${r.id}`).join(', ')}. Задача ${taskKey}, в её цели список. Назначь ответственного: hub task show ${taskKey}.${note ? ` ${note}` : ''}`,
  })
  return sent.id
}

/** Что нужно знать о допущении, чтобы сказать, можно ли отменить его разбор. */
export interface ReviewedRow {
  status: 'open' | 'ok' | 'redo' | 'withdrawn'
  redo_message_id: number | null
  redo_task: string | null
  decision: string | null
  decision_status: string | null
  /** Сообщение с ответом владельца по карточке допущения. */
  decision_message: number | null
}

/** Сообщения, от доставки которых зависит отмена переделки. */
export function redoMessages(r: ReviewedRow): number[] {
  const ids: number[] = []
  if (r.redo_message_id) ids.push(r.redo_message_id)
  if (r.decision_status === 'returned' && r.decision_message) ids.push(r.decision_message)
  return ids
}

/**
 * Почему переделку нельзя вернуть в разбор. null — можно: сообщение о ней не дошло ни до одного оркестратора.
 * delivered — номера сообщений, которые хотя бы один оркестратор уже получил.
 */
export function redoUndoBlock(r: ReviewedRow, delivered: Set<number>): string | null {
  if (r.redo_message_id && delivered.has(r.redo_message_id)) {
    return `оркестратор уже получил сообщение о переделке${r.redo_task ? ` (задача ${r.redo_task})` : ''}`
  }
  if (r.decision_status === 'returned' && r.decision_message && delivered.has(r.decision_message)) {
    return `оркестратор уже получил ответ по карточке ${r.decision}`
  }
  if (!redoMessages(r).length) return 'о сообщении про переделку нет записи, и хаб не знает, дошло ли оно'
  return null
}

/** Какие из сообщений уже получил хотя бы один оркестратор. */
export async function deliveredToOrchestrators(c: Q, messageIds: number[]): Promise<Set<number>> {
  if (!messageIds.length) return new Set()
  const rows = await c.q<{ message_id: number }>(
    `select distinct x.message_id from deliveries x join agents a on a.id = x.to_agent_id
      where x.message_id = any($1::bigint[]) and a.kind = 'orchestrator' and x.state = 'delivered'`,
    [messageIds],
  )
  return new Set(rows.map((r) => r.message_id))
}

/**
 * Владелец отменяет разбор и возвращает допущения в журнал неразобранными.
 * Принятое возвращается всегда. Отправленное на переделку — только пока сообщение о ней не получил ни один оркестратор:
 * тогда сообщение гасится, а задача на переделку удаляется (или закрывается, если её успели тронуть).
 * Если хоть одно допущение вернуть нельзя, не меняется ничего.
 */
export async function undoReview(sys: Sys, body: any) {
  const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(Number).filter((n: number) => Number.isInteger(n)))] as number[]
  if (!ids.length) throw new HubError(400, 'Перечисли номера допущений в ids.')

  return tx(async (c) => {
    const owner = await ownerOf(sys.id, c)
    type Row = RedoItem & ReviewedRow & { redo_task_id: number | null; review_note: string | null }
    const select = `select s.id, s.text, s.touches, s.status, s.redo_task_id, s.redo_message_id, s.review_note,
              a.name as agent, (a.status = 'active') as agent_active, t.key as task, r.key as redo_task,
              d.key as decision, d.status as decision_status, d.result_message_id as decision_message
         from assumptions s left join agents a on a.id = s.agent_id left join tasks t on t.id = s.task_id
         left join tasks r on r.id = s.redo_task_id left join decisions d on d.id = s.decision_id`
    const rows = await c.q<Row>(`${select} where s.system_id = $1 and s.id = any($2::bigint[]) order by s.id for update of s`, [sys.id, ids])
    const missing = ids.filter((id) => !rows.some((r) => r.id === id))
    if (missing.length) throw new HubError(404, `В системе «${sys.slug}» нет допущений: ${missing.map((m) => `#${m}`).join(', ')}.`)
    const withdrawn = rows.filter((r) => r.status === 'withdrawn')
    if (withdrawn.length) {
      throw new HubError(409, `Допущения отозвали сами агенты, в разбор их не вернуть: ${withdrawn.map((r) => `#${r.id}`).join(', ')}.`)
    }
    const reviewed = rows.filter((r) => r.status !== 'open')
    const skipped = rows.filter((r) => r.status === 'open').map((r) => r.id)
    if (!reviewed.length) throw new HubError(409, 'Эти допущения и так ждут разбора: возвращать нечего. Обнови доску.')

    const redo = reviewed.filter((r) => r.status === 'redo')
    const delivered = await deliveredToOrchestrators(c, redo.flatMap(redoMessages))
    const refused = redo.map((r) => ({ r, why: redoUndoBlock(r, delivered) })).filter((x) => x.why)
    if (refused.length) {
      throw new HubError(
        409,
        `Вернуть в разбор нельзя: ${refused.map((x) => `#${x.r.id} — ${x.why}`).join('; ')}. Работа по переделке могла начаться. Если переделка не нужна, напишите оркестратору.`,
      )
    }

    const backIds = reviewed.map((r) => r.id)
    // Карточка допущения: если ответ по ней ещё не дошёл до оркестратора, гасим и его — карточка снова ждёт владельца.
    // Дошедшее «да» не отзываем: агент уже работает по допущению, оно просто возвращается в разбор.
    for (const r of reviewed) {
      if (r.decision && (r.decision_status === 'approved' || r.decision_status === 'returned')) await undoIfPending(c, sys, r.decision)
    }

    // Сообщения о переделке гасим целиком: оркестратор их не видел.
    const removed: string[] = []
    for (const messageId of new Set(redo.map((r) => r.redo_message_id).filter((x): x is number => x != null))) {
      const batch = redo.filter((r) => r.redo_message_id === messageId)
      const msg = await c.one<{ thread_id: number }>('select thread_id from messages where id = $1', [messageId])
      await c.q('update messages set cancelled_at = coalesce(cancelled_at, now()) where id = $1', [messageId])
      await c.q("update deliveries set state = 'cancelled' where message_id = $1 and state = 'pending'", [messageId])
      await emit(sys.id, 'cancelled', { message: messageId }, c)
      // Автор допущения мог получить сообщение раньше оркестратора: его предупреждаем.
      const warned = await c.q<{ to_agent_id: number }>(
        `select x.to_agent_id from deliveries x join agents a on a.id = x.to_agent_id
          where x.message_id = $1 and x.state = 'delivered' and a.kind <> 'owner' and a.status = 'active'`,
        [messageId],
      )
      const taskId = batch[0]!.redo_task_id
      const taskKey = batch[0]!.redo_task
      const rest = taskId
        ? await c.q<Row>(`${select} where s.redo_task_id = $1 and s.status = 'redo' and not (s.id = any($2::bigint[])) order by s.id for update of s`, [taskId, backIds])
        : []
      if (warned.length && msg) {
        const notice = await c.one<{ id: number }>(
          "insert into messages (system_id, thread_id, from_agent_id, type, body, cancels) values ($1, $2, $3, 'cancel', $4, $5) returning id",
          [
            sys.id,
            msg.thread_id,
            owner.id,
            `Владелец вернул допущения ${batch.map((r) => `#${r.id}`).join(', ')} в разбор: переделывать их пока не нужно.${rest.length ? '' : taskKey ? ` Задача ${taskKey} снята.` : ''}`,
            messageId,
          ],
        )
        for (const w of warned) await c.q('insert into deliveries (message_id, to_agent_id) values ($1, $2) on conflict do nothing', [notice!.id, w.to_agent_id])
        await c.q("insert into summaries (message_id, state, text, model, ready_at) select id, 'ready', body, 'none', now() from messages where id = $1", [notice!.id])
        await emit(sys.id, 'message', { message: notice!.id, thread: msg.thread_id, type: 'cancel', from: owner.id }, c)
      }
      if (!taskId || !taskKey) continue
      if (rest.length) {
        // В задаче остались другие допущения: цель переписываем, оркестратору идёт новое сообщение вместо погашенного.
        const note = rest[0]!.review_note
        await c.q('update tasks set title = $2, goal = $3, updated_at = now() where id = $1', [taskId, redoTitle(rest), redoGoal(rest, note)])
        const fresh = await announceRedo(c, sys, owner, taskKey, rest, note)
        await c.q('update assumptions set redo_message_id = $2 where id = any($1::bigint[])', [rest.map((r) => r.id), fresh])
        await emit(sys.id, 'task', { task: taskId, key: taskKey }, c)
        continue
      }
      // Допущений в задаче не осталось. Нетронутую удаляем, начатую закрываем: её историю терять нельзя.
      const task = await c.one<{ status: string; owner_id: number | null; log: number }>(
        'select t.status, t.owner_id, (select count(*)::int from task_log l where l.task_id = t.id) as log from tasks t where t.id = $1 for update of t',
        [taskId],
      )
      if (!task) continue
      if (task.status === 'PENDING' && task.owner_id == null && task.log <= 1) {
        await c.q('delete from tasks where id = $1', [taskId])
        await emit(sys.id, 'task', { key: taskKey, removed: true }, c)
        removed.push(taskKey)
      } else if (task.status !== 'STALE' && task.status !== 'ACCEPTED') {
        await c.q("update tasks set status = 'STALE', blocked_reason = null, blocked_on_id = null, updated_at = now() where id = $1", [taskId])
        await c.q("insert into task_log (task_id, agent_id, from_status, to_status, note) values ($1, $2, $3, 'STALE', $4)", [
          taskId,
          owner.id,
          task.status,
          'владелец вернул допущения в разбор, переделка не нужна',
        ])
        await emit(sys.id, 'task', { task: taskId, key: taskKey, status: 'STALE', from: task.status }, c)
      }
    }

    await c.q(
      "update assumptions set status = 'open', reviewed_at = null, review_note = null, redo_task_id = null, redo_message_id = null where id = any($1::bigint[])",
      [backIds],
    )
    await emit(sys.id, 'assumption_review', { ids: backIds, verdict: 'undo' }, c)
    return { ids: backIds, skipped, removed_tasks: removed }
  })
}

/**
 * Владелец разбирает допущения пачкой. ok — принять. redo — собрать отмеченные в одну задачу на переделку
 * и сообщить оркестратору и авторам.
 */
export async function review(sys: Sys, body: any) {
  const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(Number).filter((n: number) => Number.isInteger(n)))] as number[]
  if (!ids.length) throw new HubError(400, 'Перечисли номера допущений в ids.')
  const verdict = String(body?.verdict ?? '')
  if (verdict !== 'ok' && verdict !== 'redo') throw new HubError(400, 'Вердикт: ok (принять) или redo (на переделку).')
  const note = typeof body?.note === 'string' && body.note.trim() ? body.note.trim() : null

  return tx(async (c) => {
    const owner = await ownerOf(sys.id, c)
    const rows = await c.q<{
      id: number
      text: string
      touches: Touch[]
      status: string
      agent_id: number | null
      agent: string | null
      agent_active: boolean | null
      task: string | null
      decision: string | null
      decision_status: string | null
    }>(
      `select s.id, s.text, s.touches, s.status, s.agent_id, a.name as agent, (a.status = 'active') as agent_active,
              t.key as task, d.key as decision, d.status as decision_status
         from assumptions s left join agents a on a.id = s.agent_id left join tasks t on t.id = s.task_id
         left join decisions d on d.id = s.decision_id
        where s.system_id = $1 and s.id = any($2::bigint[]) order by s.id for update of s`,
      [sys.id, ids],
    )
    const missing = ids.filter((id) => !rows.some((r) => r.id === id))
    if (missing.length) throw new HubError(404, `В системе «${sys.slug}» нет допущений: ${missing.map((m) => `#${m}`).join(', ')}.`)
    const open = rows.filter((r) => r.status === 'open')
    const skipped = rows.filter((r) => r.status !== 'open').map((r) => r.id)
    if (!open.length) throw new HubError(409, 'Эти допущения уже разобраны или отозваны. Обнови доску.')
    const openIds = open.map((r) => r.id)

    let taskKey: string | null = null
    let taskId: number | null = null
    let redoMessage: number | null = null
    if (verdict === 'redo') {
      const n = await c.one<{ n: number }>("select count(*)::int + 1 as n from tasks where system_id = $1 and key like 'REDO-%'", [sys.id])
      let num = n!.n
      while (await c.one('select 1 from tasks where system_id = $1 and key = $2', [sys.id, `REDO-${num}`])) num++
      taskKey = `REDO-${num}`
      const task = await c.one<{ id: number }>(
        'insert into tasks (system_id, key, title, goal, created_by) values ($1, $2, $3, $4, $5) returning id',
        [sys.id, taskKey, redoTitle(open), redoGoal(open, note), owner.id],
      )
      await c.q("insert into task_log (task_id, agent_id, to_status, note) values ($1, $2, 'PENDING', 'создана владельцем при разборе допущений')", [task!.id, owner.id])
      await emit(sys.id, 'task', { task: task!.id, key: taskKey, status: 'PENDING' }, c)
      taskId = task!.id

      redoMessage = await announceRedo(c, sys, owner, taskKey, open, note)
    }

    // Допущение ждало подтверждения карточкой: вердикт закрывает и её, чтобы агент получил ответ.
    for (const r of open) {
      if (!r.decision || r.decision_status !== 'open') continue
      if (verdict === 'ok') await decideIn(c, sys, owner.id, r.decision, 'approve', { note })
      else await decideIn(c, sys, owner.id, r.decision, 'return', { note: `Допущение отправлено на переделку, задача ${taskKey}.${note ? ` ${note}` : ''}` })
    }

    await c.q(
      'update assumptions set status = $2, redo_task_id = $3, redo_message_id = $5, reviewed_at = now(), review_note = $4 where id = any($1::bigint[])',
      [openIds, verdict, taskId, note, redoMessage],
    )
    await emit(sys.id, 'assumption_review', { ids: openIds, verdict, task: taskKey }, c)
    return { verdict, ids: openIds, skipped, task: taskKey }
  })
}
