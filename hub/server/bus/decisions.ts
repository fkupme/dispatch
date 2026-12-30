import { type Q, q, tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Agent, type Ctx, type Sys, HubError, actionRule, agentByName, need, ownerOf, requireAgent, setting } from './core'
import { type Launch, applyLaunch, launchCard, revertLaunch } from './launch'

export interface Option {
  id: string
  title: string
  /** Последствия одной строкой, без знака. Подробная карточка вместо них даёт pros и cons. */
  consequences?: string
  pros: string[]
  cons: string[]
  cost: string | null
  undo: string | null
  /** Номера записей агентов, которые возражали против варианта. */
  against?: number[]
}

export interface Fact {
  label: string
  value: string
}

const FACTS_MAX = 4

interface DecisionRow {
  id: number
  key: string
  kind: 'ask' | 'yes'
  question: string
  short: string | null
  action: string | null
  options: Option[]
  status: 'open' | 'provisional' | 'approved' | 'returned' | 'withdrawn'
  chosen: string | null
  note: string | null
  created_by: number | null
  thread_id: number | null
  result_message_id: number | null
  executed_at: Date | null
  prev_status: 'open' | 'provisional' | null
  prev_note: string | null
  provisional_option: string | null
  cancel_state: 'sent' | 'in-time' | 'too-late' | null
  irreversible: boolean
  rollback_state: 'sent' | 'done' | null
  /** Только у карточки launch-request: что открыть и что стояло раньше. */
  launch: Launch | null
}

/**
 * Карточка решения для владельца. Агенты не задают владельцу вопросы напрямую:
 * вопрос к нему оформляется здесь, с вариантами и рекомендацией.
 */
export async function create(ctx: Ctx) {
  const { agent } = await requireAgent(ctx)
  return tx((c) => createCard(c, ctx.sys, agent, ctx.body ?? {}))
}

/** Просьба оркестратора открыть запуск агентов. Карточку собирает хаб: в ней написано ровно то, что он откроет. */
export async function launchRequest(ctx: Ctx) {
  return tx(async (c) => {
    const { agent, card, launch } = await launchCard(ctx, c)
    return { ...(await createCard(c, ctx.sys, agent, card, launch)), question: card.question }
  })
}

/** Создание карточки внутри открытой транзакции. Им же пользуется журнал допущений. */
export async function createCard(c: Q, sys: Sys, agent: Agent, b: any, launch: Launch | null = null) {
  const question = need(b.question, 'вопрос')
  const kind = String(b.kind ?? 'ask')
  if (kind !== 'ask' && kind !== 'yes') {
    throw new HubError(400, `Неизвестный вид карточки «${kind}». Есть: ask (нужен выбор из вариантов) и yes (достаточно «да» на действие).`)
  }
  const options = normalizeOptions(b.options, kind)
  const facts = normalizeFacts(b.facts)
  const action = b.action ? String(b.action).trim() : null
  if (action === 'launch' && !launch) {
    throw new HubError(400, 'Просьбу открыть запуск агентов оформляет своя команда: hub launch-request "что прошу и зачем" [--stage all] [--limit <сколько>].')
  }
  if (kind === 'yes' && !action) {
    const known = Object.keys(sys.charter?.actions ?? {})
    throw new HubError(
      400,
      `Карточке «достаточно да» нужен вид действия (--action): по нему устав говорит, можно ли действие откатить.${known.length ? ` Виды в уставе: ${known.join(', ')}.` : ' В уставе виды действий пока не описаны: без описания действие считается необратимым.'}`,
    )
  }
  const provisional = b.provisional ? String(b.provisional) : null
  if (provisional && kind === 'yes') throw new HubError(400, 'Карточку «достаточно да» нельзя применить временно: действие либо разрешено владельцем, либо нет.')
  if (provisional && !options.some((o) => o.id === provisional)) {
    throw new HubError(400, `Временный вариант «${provisional}» не входит в список вариантов.`)
  }
  if (provisional) {
    if (agent.kind !== 'orchestrator') throw new HubError(403, 'Применить вариант временно может только оркестратор.')
    const limit = setting(sys, 'provisional_limit')
    const open = await c.one<{ n: number }>("select count(*)::int as n from decisions where system_id = $1 and status = 'provisional'", [sys.id])
    if (open!.n >= limit) {
      throw new HubError(409, `Временных решений уже ${open!.n}, предел устава ${limit}. Оформи карточку без временного варианта и дождись владельца.`)
    }
  }

  // Кто возражал против варианта: при создании называют имена, храним номера записей.
  const rawOptions = Array.isArray(b.options) ? b.options : []
  for (const [i, o] of options.entries()) {
    const names = nameList(rawOptions[i]?.against)
    if (!names.length) continue
    const ids: number[] = []
    for (const name of names) {
      const who = await agentByName(sys.id, name, c)
      if (who.kind === 'owner') throw new HubError(400, `Против варианта ${o.id} назван владелец. В against перечисляют агентов, которые возражали: владелец решает карточку сам.`)
      if (!ids.includes(who.id)) ids.push(who.id)
    }
    o.against = ids
  }

  const task = b.task ? await c.one<{ id: number }>('select id from tasks where system_id = $1 and key = $2', [sys.id, String(b.task)]) : null
  if (b.task && !task) throw new HubError(404, `Нет задачи ${b.task}. Проверь ключ: hub task list.`)
  const source = b.message
    ? await c.one<{ id: number; thread_id: number }>('select id, thread_id from messages where system_id = $1 and id = $2', [sys.id, Number(b.message)])
    : null
  if (b.message && !source) throw new HubError(404, `Нет сообщения #${b.message}: первоисточником может быть только сообщение этой системы.`)
  // Ответ владельца уйдёт в ветку первоисточника, а если его нет — в ветку задачи.
  const thread =
    source?.thread_id ??
    (task ? (await c.one<{ id: number }>('select id from threads where task_id = $1 order by id limit 1', [task.id]))?.id : null) ??
    null

  const status = provisional ? 'provisional' : 'open'
  const rule = actionRule(sys, action)
  const n = await c.one<{ n: number }>('select count(*)::int + 1 as n from decisions where system_id = $1', [sys.id])
  const key = `DEC-${String(n!.n).padStart(3, '0')}`
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const row = await c.one<{ id: number }>(
    `insert into decisions (system_id, key, question, options, recommendation, status, chosen, provisional_by, provisional_option,
                            note, created_by, kind, short, action, yes_label, irreversible, if_silent, context, message_id, task_id, thread_id, facts, launch)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $7, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22) returning id`,
    [
      sys.id,
      key,
      question,
      JSON.stringify(options),
      text(b.recommendation),
      status,
      provisional,
      provisional ? agent.id : null,
      text(b.note),
      agent.id,
      kind,
      text(b.short),
      action,
      kind === 'yes' ? (text(b.yes_label) ?? 'Да') : null,
      rule.irreversible,
      text(b.if_silent),
      text(b.context),
      source?.id ?? null,
      task?.id ?? null,
      thread,
      JSON.stringify(facts),
      launch ? JSON.stringify(launch) : null,
    ],
  )
  await linkBlocks(c, sys.id, row!.id, Array.isArray(b.blocks) ? b.blocks : [])
  await emit(sys.id, 'decision', { decision: row!.id, key, status }, c)
  return { id: row!.id, key, status, kind, irreversible: rule.irreversible, undo: rule.undo }
}

function normalizeOptions(raw: unknown, kind: string): Option[] {
  const list = Array.isArray(raw) ? raw : []
  if (kind === 'ask' && list.length < 2) {
    throw new HubError(400, 'Нужно минимум два варианта решения. Если от владельца нужно только «да» на действие, оформи карточку вида yes: --kind yes --action <вид действия>.')
  }
  const lines = (v: unknown): string[] =>
    (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []).map((x) => String(x).trim()).filter(Boolean)
  const seen = new Set<string>()
  return list.map((o, i) => {
    const id = String(o?.id ?? String.fromCharCode(65 + i)).trim()
    if (seen.has(id)) throw new HubError(400, `Вариант «${id}» указан дважды. У каждого варианта своя буква.`)
    seen.add(id)
    return {
      id,
      title: need(o?.title ?? o, `название варианта ${id}`),
      consequences: typeof o?.consequences === 'string' && o.consequences.trim() ? o.consequences.trim() : undefined,
      pros: lines(o?.pros),
      cons: lines(o?.cons),
      cost: typeof o?.cost === 'string' && o.cost.trim() ? o.cost.trim() : null,
      undo: typeof o?.undo === 'string' && o.undo.trim() ? o.undo.trim() : null,
    }
  })
}

/** Имена из строки «a, b» или массива: без пустых. */
function nameList(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(',') : []
  return parts.map((s) => s.trim()).filter(Boolean)
}

/** Факты карточки: пары «подпись — значение», не больше четырёх. */
function normalizeFacts(raw: unknown): Fact[] {
  if (raw === undefined || raw === null) return []
  const shape = 'Факты карточки (facts) — список пар: [{"label": "Ветка", "value": "cancel-with-fee"}].'
  if (!Array.isArray(raw)) throw new HubError(400, shape)
  if (raw.length > FACTS_MAX) {
    throw new HubError(400, `У карточки может быть не больше ${FACTS_MAX} фактов, передано ${raw.length}. Оставь главное (ветка, коммит, проверки), остальное напиши в context.`)
  }
  const flat = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim() : '')
  return raw.map((f, i) => {
    const label = flat(Array.isArray(f) ? f[0] : f?.label)
    const value = flat(Array.isArray(f) ? f[1] : f?.value)
    if (!label || !value) throw new HubError(400, `У факта ${i + 1} нет подписи или значения. ${shape}`)
    return { label, value }
  })
}

/** Какие задачи держит решение. Элемент — ключ задачи или { task, note }: что задача будет делать после ответа. */
async function linkBlocks(c: Q, systemId: number, decisionId: number, blocks: Array<string | { task?: string; note?: string }>): Promise<void> {
  for (const b of blocks) {
    const key = typeof b === 'string' ? b : String(b?.task ?? '')
    const note = typeof b === 'string' ? null : b?.note ? String(b.note) : null
    const task = await c.one<{ id: number }>('select id from tasks where system_id = $1 and key = $2', [systemId, key])
    if (!task) throw new HubError(404, `Нет задачи ${key || '(пустой ключ)'}: решение может держать только существующую задачу.`)
    await c.q(
      'insert into decision_blocks (decision_id, task_id, note) values ($1, $2, $3) on conflict (decision_id, task_id) do update set note = excluded.note',
      [decisionId, task.id, note],
    )
  }
}

/** Устав изменился: у ещё не решённых карточек пересчитываем необратимость по новому уставу. */
export async function refreshIrreversible(c: Q, sys: Sys): Promise<void> {
  const rows = await c.q<{ id: number; action: string; irreversible: boolean }>(
    "select id, action, irreversible from decisions where system_id = $1 and status in ('open', 'provisional') and action is not null",
    [sys.id],
  )
  for (const r of rows) {
    const now = actionRule(sys, r.action).irreversible
    if (now !== r.irreversible) await c.q('update decisions set irreversible = $2 where id = $1', [r.id, now])
  }
}

export async function list(ctx: Ctx) {
  return decisionList(ctx.sys.id, ctx.query.status)
}

export async function decisionList(systemId: number, status?: string) {
  const rows = await q<any>(
    `select d.key, d.kind, d.short, d.question, d.options, d.recommendation, d.status, d.chosen, d.note,
            d.action, d.yes_label, d.irreversible, d.if_silent, d.context, k.key as task, d.message_id as message,
            c.name as created_by, p.name as provisional_by, d.created_at, d.decided_at, d.executed_at, d.cancel_state as cancel,
            d.facts, d.rollback_state as rollback,
            coalesce((select json_agg(t.key order by t.key) from decision_blocks b join tasks t on t.id = b.task_id
                       where b.decision_id = d.id), '[]') as blocks
       from decisions d left join agents c on c.id = d.created_by left join agents p on p.id = d.provisional_by
       left join tasks k on k.id = d.task_id
      where d.system_id = $1 and ($2::text is null or d.status = $2)
      order by d.status in ('open', 'provisional') desc, d.id desc`,
    [systemId, status ?? null],
  )
  // Возражавших храним номерами, агенту показываем имена.
  const ids = [...new Set(rows.flatMap((r) => (r.options as Option[]).flatMap((o) => o.against ?? [])))]
  const names = new Map((ids.length ? await q<{ id: number; name: string }>('select id, name from agents where id = any($1::int[])', [ids]) : []).map((a) => [a.id, a.name]))
  for (const r of rows) {
    r.options = (r.options as Option[]).map((o) => ({ ...o, against: (o.against ?? []).map((id) => names.get(id)).filter(Boolean) }))
  }
  return rows
}

async function locked(c: Q, sys: Sys, key: string): Promise<DecisionRow> {
  const d = await c.one<DecisionRow>('select * from decisions where system_id = $1 and key = $2 for update', [sys.id, key])
  if (!d) throw new HubError(404, `Нет решения ${key}.`)
  return d
}

/** Решение владельца. Вызывается из дашборда. Автору карточки и оркестраторам уходит сообщение. */
export async function decide(sys: Sys, ownerId: number, key: string, action: 'approve' | 'return', body: any) {
  return tx((c) => decideIn(c, sys, ownerId, key, action, body))
}

export async function decideIn(c: Q, sys: Sys, ownerId: number, key: string, action: 'approve' | 'return', body: any) {
  const d = await locked(c, sys, key)
  if (d.cancel_state === 'sent') {
    throw new HubError(409, `По решению ${key} отправлена просьба об отмене, исход ещё не известен. Дождись ответа оркестратора: решение либо вернётся, либо останется выполненным.`)
  }
  if (d.status === 'withdrawn') {
    throw new HubError(409, `Карточка ${key} отозвана: допущение записали по ошибке. Отвечать на неё не нужно. Обнови доску.`)
  }
  if (d.status === 'approved') {
    throw new HubError(409, `Решение ${key} уже утверждено. Чтобы решить иначе, сначала отмени ответ, а если действие выполнено — нужно новое решение об откате.`)
  }
  if (action === 'return' && d.status === 'returned') throw new HubError(409, `Решение ${key} уже возвращено на уточнение.`)

  const note = typeof body?.note === 'string' && body.note.trim() ? body.note.trim() : null
  let text: string
  let chosen = d.chosen
  if (action === 'approve') {
    const given = typeof body?.option === 'string' ? body.option.trim() : ''
    if (d.kind === 'yes' && (!given || given === 'yes')) {
      // Карточке «достаточно да» вариант не нужен: экран шлёт option: "yes" или не шлёт ничего.
      chosen = 'yes'
      text = `Решение ${key} утверждено владельцем: «да» на «${d.short ?? d.question}».`
    } else {
      const option = need(body?.option, 'вариант (option)')
      const picked = d.options.find((o) => o.id === option)
      if (!picked) {
        const have = d.options.map((o) => o.id).join(', ')
        throw new HubError(400, `У решения ${key} нет варианта «${option}». ${d.kind === 'yes' ? `Карточке «достаточно да» вариант не нужен${have ? `, а из своих у неё есть: ${have}` : ''}.` : `Есть: ${have}.`}`)
      }
      chosen = picked.id
      text = `Решение ${key} утверждено владельцем: вариант ${picked.id} — ${picked.title}.`
    }
    if (note) text += ` ${note}`
    // Единственное место, где «да» владельца меняет настройку хаба. Остальные решения исполняет оркестратор.
    text += d.launch
      ? ` ${await applyLaunch(c, sys.id, d.id, d.launch)}`
      : ` Когда решение исполнено, оркестратор отмечает это командой: hub decision done ${key}.`
  } else {
    text = `Решение ${key} возвращено владельцем на уточнение: ${need(body?.note, 'что уточнить (note)')}`
  }

  // Сообщаем автору карточки и оркестраторам: решение меняет то, что им можно делать.
  const recipients = await c.q<{ id: number }>(
    "select id from agents where system_id = $1 and status = 'active' and kind <> 'owner' and (id = $2 or kind = 'orchestrator')",
    [sys.id, d.created_by],
  )
  const thread =
    d.thread_id ??
    (await c.one<{ id: number }>('insert into threads (system_id, title, created_by) values ($1, $2, $3) returning id', [
      sys.id,
      `Решение ${key}`,
      ownerId,
    ]))!.id
  const msg = await systemNote(c, sys.id, thread, ownerId, 'result', text, recipients.map((r) => r.id))

  const status = action === 'approve' ? 'approved' : 'returned'
  const executed = action === 'approve' && d.launch !== null
  const fresh = d.status === 'open' || d.status === 'provisional'
  await c.q(
    `update decisions set status = $2, chosen = $3, note = $4, decided_at = now(), thread_id = $5, result_message_id = $6,
            executed_at = case when $9 then now() end, cancel_state = null, cancel_message_id = null, prev_status = $7, prev_note = $8
      where id = $1`,
    [
      d.id,
      status,
      chosen,
      note ?? d.note,
      thread,
      msg,
      // Повторный ответ после «вернуть» помнит состояние до первого ответа.
      fresh ? d.status : (d.prev_status ?? 'open'),
      fresh ? d.note : d.prev_note,
      executed,
    ],
  )
  // Карточка допущения: ответ владельца меняет статус самого допущения.
  await c.q('update assumptions set status = $2, reviewed_at = now(), review_note = $3 where decision_id = $1', [
    d.id,
    action === 'approve' ? 'ok' : 'redo',
    note,
  ])
  await emit(sys.id, 'decision', { decision: d.id, key, status }, c)
  return { key, status, handoff: executed ? ('executed' as const) : ('pending' as const) }
}

/**
 * Закрывает нерешённую карточку без ответа владельца: допущение, которое она подтверждала, отозвано.
 * «Вернуть» здесь не подходит: это ответ владельца, он ушёл бы команде от его имени и отправил допущение на переделку.
 */
export async function withdrawIn(c: Q, sys: Sys, key: string, reason: string): Promise<void> {
  const d = await locked(c, sys, key)
  if (d.status !== 'open' && d.status !== 'provisional') throw new HubError(409, `По решению ${key} владелец уже ответил, отозвать карточку нельзя.`)
  await c.q("update decisions set status = 'withdrawn', note = $2, decided_at = now(), prev_status = $3, prev_note = $4 where id = $1", [d.id, reason, d.status, d.note])
  await emit(sys.id, 'decision', { decision: d.id, key, status: 'withdrawn' }, c)
}

/** Сообщение от имени владельца или агента по служебному поводу: без разбора адресатов, сразу с готовой выжимкой. */
async function systemNote(c: Q, systemId: number, thread: number, fromId: number, type: string, body: string, to: number[], cancels: number | null = null): Promise<number> {
  const msg = await c.one<{ id: number }>(
    'insert into messages (system_id, thread_id, from_agent_id, type, body, cancels) values ($1, $2, $3, $4, $5, $6) returning id',
    [systemId, thread, fromId, type, body, cancels],
  )
  for (const id of to) await c.q('insert into deliveries (message_id, to_agent_id) values ($1, $2) on conflict do nothing', [msg!.id, id])
  await c.q("insert into summaries (message_id, state, text, model, ready_at) values ($1, 'ready', $2, 'none', now())", [msg!.id, body])
  await emit(systemId, 'message', { message: msg!.id, thread, type, from: fromId }, c)
  return msg!.id
}

/** Возвращает решение в состояние до ответа владельца. */
async function restore(c: Q, d: DecisionRow, cancel: 'in-time' | null): Promise<'open' | 'provisional'> {
  const status = d.prev_status ?? 'open'
  await c.q(
    `update decisions set status = $2, chosen = $3, note = $4, decided_at = null, result_message_id = null, executed_at = null,
            prev_status = null, prev_note = null, cancel_state = $5
      where id = $1`,
    [d.id, status, status === 'provisional' ? d.provisional_option : null, d.prev_note, cancel],
  )
  await c.q("update assumptions set status = 'open', reviewed_at = null, review_note = null where decision_id = $1", [d.id])
  return status
}

/** Кому ушёл ответ владельца и получил ли его тот, кто исполняет решение. */
async function answerSide(c: Q, d: DecisionRow): Promise<{ got: Array<{ to_agent_id: number; state: string; kind: string }>; delivered: boolean }> {
  const got = d.result_message_id
    ? await c.q<{ to_agent_id: number; state: string; kind: string }>(
        `select x.to_agent_id, x.state, a.kind from deliveries x join agents a on a.id = x.to_agent_id
          where x.message_id = $1 and a.kind <> 'owner'`,
        [d.result_message_id],
      )
    : []
  // Исполняет решение оркестратор, поэтому смотрим на доставку ему. Нет оркестраторов — на всех получателей.
  const side = got.some((g) => g.kind === 'orchestrator') ? got.filter((g) => g.kind === 'orchestrator') : got
  return { got, delivered: side.some((g) => g.state === 'delivered') }
}

/** Полная отмена ответа, который исполнитель ещё не получил: ответ гасится, решение возвращается в прежнее состояние. */
async function undoFull(c: Q, sys: Sys, d: DecisionRow, got: Array<{ to_agent_id: number; state: string }>): Promise<'open' | 'provisional'> {
  if (d.result_message_id) {
    await c.q('update messages set cancelled_at = now() where id = $1', [d.result_message_id])
    await c.q("update deliveries set state = 'cancelled' where message_id = $1 and state = 'pending'", [d.result_message_id])
    await emit(sys.id, 'cancelled', { message: d.result_message_id }, c)
  }
  // Автор карточки мог получить ответ раньше оркестратора: его предупреждаем отдельно.
  const warned = got.filter((g) => g.state === 'delivered').map((g) => g.to_agent_id)
  if (warned.length) {
    const owner = await ownerOf(sys.id, c)
    await systemNote(
      c,
      sys.id,
      d.thread_id!,
      owner.id,
      'cancel',
      `Владелец отменил свой ответ по решению ${d.key}: оно снова ждёт владельца. Если начал по нему работу, остановись.`,
      warned,
      d.result_message_id,
    )
  }
  const status = await restore(c, d, null)
  await emit(sys.id, 'decision', { decision: d.id, key: d.key, status, undone: 'full' }, c)
  return status
}

/**
 * Гасит ответ владельца, только если исполнитель его ещё не получил. Иначе ничего не делает и возвращает false.
 * Нужен журналу допущений: вернуть допущение в разбор вместе с его карточкой.
 */
export async function undoIfPending(c: Q, sys: Sys, key: string): Promise<boolean> {
  const d = await locked(c, sys, key)
  if ((d.status !== 'approved' && d.status !== 'returned') || d.executed_at || d.cancel_state === 'sent') return false
  const { got, delivered } = await answerSide(c, d)
  if (delivered) return false
  await undoFull(c, sys, d, got)
  return true
}

/**
 * Владелец отменяет свой ответ. Что это значит, зависит от того, где ответ сейчас:
 * оркестраторы его не получили — гасим целиком; получили, но не выполнили — просим отменить; выполнили — отмены нет.
 */
export async function undo(sys: Sys, key: string) {
  return tx(async (c) => {
    const d = await locked(c, sys, key)
    if (d.status !== 'approved' && d.status !== 'returned') {
      throw new HubError(409, `По решению ${key} нет ответа владельца, отменять нечего.`)
    }
    if (d.executed_at) {
      throw new HubError(409, d.launch ? `Запуск по решению ${key} хаб уже открыл. Чтобы закрыть его, откатите решение: вернутся прежние настройки.` : `Решение ${key} уже выполнено, отменить его нельзя: нужно новое решение об откате.`)
    }
    if (d.cancel_state === 'sent') {
      throw new HubError(409, `Просьба об отмене решения ${key} уже отправлена. Исход сообщит оркестратор.`)
    }
    const { got, delivered } = await answerSide(c, d)
    if (!delivered) {
      await undoFull(c, sys, d, got)
      return { key, handoff: 'none' as const, undone: 'full' as const }
    }

    const owner = await ownerOf(sys.id, c)
    const cancelId = await systemNote(
      c,
      sys.id,
      d.thread_id!,
      owner.id,
      'cancel',
      `Срочно: владелец просит отменить решение ${key}. Если действие ещё не выполнено, не выполняй его и сообщи: hub decision cancel-result ${key} in-time. Если уже выполнено, сообщи: hub decision cancel-result ${key} too-late.`,
      got.map((g) => g.to_agent_id),
      d.result_message_id,
    )
    await c.q("update decisions set cancel_state = 'sent', cancel_message_id = $2 where id = $1", [d.id, cancelId])
    await emit(sys.id, 'decision', { decision: d.id, key, status: d.status, cancel: 'sent' }, c)
    return { key, handoff: 'delivered' as const, undone: 'cancel-sent' as const }
  })
}

/**
 * Владелец просит откатить выполненное действие. Хаб сам ничего не откатывает: оркестраторам уходит срочная просьба.
 * Исключение — launch: его хаб выполнил сам, сам и возвращает, а оркестраторам сообщает.
 * Откатить можно только то, что устав назвал обратимым.
 */
export async function rollback(sys: Sys, key: string) {
  return tx(async (c) => {
    const d = await locked(c, sys, key)
    if (d.status !== 'approved') {
      throw new HubError(409, `По решению ${key} нет утверждённого ответа владельца (сейчас ${d.status}): откатывать нечего.`)
    }
    if (!d.executed_at) {
      throw new HubError(409, `Решение ${key} ещё не выполнено: откатывать нечего. Пока действие не сделано, ответ можно отменить.`)
    }
    if (d.action === 'assumption') {
      throw new HubError(409, `Решение ${key} подтверждает допущение, отката у него нет. Если допущение оказалось неверным, отправьте его на переделку в журнале допущений.`)
    }
    if (!d.action) {
      throw new HubError(409, `У решения ${key} нет вида действия, поэтому по уставу нельзя сказать, откатывается ли оно. Чтобы решить иначе, нужно новое решение.`)
    }
    const rule = actionRule(sys, d.action)
    if (d.irreversible) {
      throw new HubError(409, `Действие по решению ${key} необратимо${rule.undo ? ` (в уставе: ${rule.undo})` : ''}. Откатить его нельзя.`)
    }
    if (d.rollback_state === 'sent') throw new HubError(409, `Просьба откатить решение ${key} уже отправлена. Оркестратор отметит, когда откатит.`)
    if (d.rollback_state === 'done') throw new HubError(409, `Решение ${key} уже откатили.`)
    const orchestrators = await c.q<{ id: number }>("select id from agents where system_id = $1 and kind = 'orchestrator' and status = 'active'", [sys.id])
    if (!orchestrators.length && !d.launch) throw new HubError(409, `В системе «${sys.slug}» нет действующего оркестратора: просить об откате некого.`)
    const owner = await ownerOf(sys.id, c)
    const thread =
      d.thread_id ??
      (await c.one<{ id: number }>('insert into threads (system_id, title, created_by) values ($1, $2, $3) returning id', [sys.id, `Решение ${key}`, owner.id]))!.id
    const msg = await systemNote(
      c,
      sys.id,
      thread,
      owner.id,
      'note',
      d.launch
        ? `Владелец отменил разрешение ${key} («${d.short ?? d.question}»), хаб уже вернул прежние настройки. ${await revertLaunch(c, sys.id, d.launch)}`
        : `Срочно: владелец просит откатить выполненное решение ${key} («${d.short ?? d.question}»).${rule.undo ? ` По уставу это действие откатывается так: ${rule.undo}.` : ''} Откати и отметь: hub decision rolled-back ${key}.`,
      orchestrators.map((o) => o.id),
    )
    const state = d.launch ? ('done' as const) : ('sent' as const)
    await c.q(
      `update decisions set rollback_state = $4, rollback_message_id = $2, rollback_asked_at = now(), thread_id = $3,
              rolled_back_at = case when $4 = 'done' then now() end where id = $1`,
      [d.id, msg, thread, state],
    )
    await emit(sys.id, 'decision', { decision: d.id, key, status: d.status, rollback: state }, c)
    return { key, rollback: state }
  })
}

async function orchestratorOnly(ctx: Ctx, what: string): Promise<Agent> {
  const { agent } = await requireAgent(ctx)
  if (agent.kind !== 'orchestrator') throw new HubError(403, `${what} может только оркестратор: он исполняет решения владельца.`)
  return agent
}

/** Оркестратор сообщает: действие по решению выполнено. С этого момента отмены нет. */
export async function done(ctx: Ctx) {
  const agent = await orchestratorOnly(ctx, 'Отметить решение выполненным')
  const key = ctx.params.key!
  return tx(async (c) => {
    const d = await locked(c, ctx.sys, key)
    if (d.status !== 'approved') {
      throw new HubError(409, `Решение ${key} не утверждено владельцем (сейчас ${d.status}). Выполнять и отмечать нечего.`)
    }
    if (d.cancel_state === 'sent') {
      throw new HubError(409, `Владелец просил отменить решение ${key}. Сообщи исход: hub decision cancel-result ${key} in-time (не выполнял) или too-late (уже выполнено).`)
    }
    if (!d.executed_at) {
      await c.q('update decisions set executed_at = now() where id = $1', [d.id])
      await emit(ctx.sys.id, 'decision', { decision: d.id, key, status: d.status, executed: true, by: agent.id }, c)
    }
    return { key, status: d.status, handoff: 'executed' as const }
  })
}

/** Оркестратор сообщает исход просьбы об отмене: успели остановить или действие уже выполнено. */
export async function cancelResult(ctx: Ctx) {
  const agent = await orchestratorOnly(ctx, 'Сообщить исход отмены')
  const key = ctx.params.key!
  const outcome = String(ctx.body?.outcome ?? '')
  if (outcome !== 'in-time' && outcome !== 'too-late') {
    throw new HubError(400, 'Исход отмены: in-time (успели, действие не выполнено) или too-late (не успели, действие выполнено).')
  }
  return tx(async (c) => {
    const d = await locked(c, ctx.sys, key)
    if (d.cancel_state !== 'sent') {
      throw new HubError(409, `По решению ${key} нет просьбы об отмене, на которую ждут ответ.`)
    }
    if (outcome === 'in-time') {
      if (d.result_message_id) await c.q('update messages set cancelled_at = coalesce(cancelled_at, now()) where id = $1', [d.result_message_id])
      const status = await restore(c, d, 'in-time')
      await emit(ctx.sys.id, 'decision', { decision: d.id, key, status, cancel: 'in-time', by: agent.id }, c)
      return { key, status, cancel: outcome }
    }
    await c.q(
      "update decisions set cancel_state = 'too-late', executed_at = case when status = 'approved' then coalesce(executed_at, now()) else executed_at end where id = $1",
      [d.id],
    )
    await emit(ctx.sys.id, 'decision', { decision: d.id, key, status: d.status, cancel: 'too-late', by: agent.id }, c)
    return { key, status: d.status, cancel: outcome }
  })
}

/** Оркестратор сообщает: действие по решению откатили, как просил владелец. */
export async function rolledBack(ctx: Ctx) {
  const agent = await orchestratorOnly(ctx, 'Отметить откат')
  const key = ctx.params.key!
  return tx(async (c) => {
    const d = await locked(c, ctx.sys, key)
    if (!d.rollback_state) {
      throw new HubError(409, `Владелец не просил откатить решение ${key}: отмечать нечего. Откат начинается с просьбы владельца.`)
    }
    if (d.rollback_state === 'sent') {
      await c.q("update decisions set rollback_state = 'done', rolled_back_at = now() where id = $1", [d.id])
      await emit(ctx.sys.id, 'decision', { decision: d.id, key, status: d.status, rollback: 'done', by: agent.id }, c)
    }
    return { key, rollback: 'done' as const }
  })
}

export async function show(ctx: Ctx) {
  const rows = await decisionList(ctx.sys.id)
  const d = rows.find((r: any) => r.key === ctx.params.key)
  if (!d) throw new HubError(404, `Нет решения ${ctx.params.key}.`)
  return d
}
