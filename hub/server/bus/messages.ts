import { type Q, q, one, tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Agent, type Ctx, type Sys, HubError, NEEDS_ANSWER, agentByName, need, requireAgent, setting } from './core'
import { ringTick, takeDeliveries } from './delivery'
import { endOwnerWait } from './waits'

const TYPES = ['note', 'question', 'blocker', 'proposal', 'objection', 'result']

export interface SendInput {
  to?: string[]
  thread?: number
  task?: string
  title?: string
  type?: string
  text?: string
  reply_to?: number
  because?: string
}

/** Отправка сообщения от имени агента. */
export async function send(ctx: Ctx) {
  const { agent, inc } = await requireAgent(ctx)
  const result = await post(ctx.sys, agent, inc.id, ctx.body ?? {})
  // Простаивающих адресатов будим сразу, не дожидаясь таймера.
  await ringTick(ctx.sys).catch(() => {})
  return result
}

export async function post(sys: Sys, from: Agent, incarnationId: number | null, input: SendInput) {
  return tx((c) => postIn(c, sys, from, incarnationId, input))
}

/** То же внутри уже открытой транзакции: для действий, которые вместе с сообщением меняют что-то ещё. */
export async function postIn(c: Q, sys: Sys, from: Agent, incarnationId: number | null, input: SendInput) {
  const type = input.type ?? 'note'
  if (!TYPES.includes(type)) throw new HubError(400, `Неизвестный тип «${type}». Есть: ${TYPES.join(', ')}. Отмена делается командой hub cancel.`)
  let body = need(input.text, 'текст сообщения')
  if (type === 'objection') {
    const because = need(input.because, 'основание возражения (--because)')
    body = `${body}\n\nОснование: ${because}`
  }

  {
    let threadId: number | null = null
    let original: { id: number; thread_id: number; from_agent_id: number | null; type: string } | null = null

    if (input.reply_to) {
      original = await c.one('select id, thread_id, from_agent_id, type from messages where id = $1 and system_id = $2', [
        input.reply_to,
        sys.id,
      ])
      if (!original) throw new HubError(404, `Нет сообщения #${input.reply_to}.`)
      threadId = original.thread_id
    } else if (input.thread) {
      const t = await c.one<{ id: number }>('select id from threads where id = $1 and system_id = $2', [input.thread, sys.id])
      if (!t) throw new HubError(404, `Нет ветки ${input.thread}.`)
      threadId = t.id
    } else if (input.task) {
      const task = await c.one<{ id: number; title: string }>('select id, title from tasks where system_id = $1 and key = $2', [
        sys.id,
        input.task,
      ])
      if (!task) throw new HubError(404, `Нет задачи ${input.task}.`)
      const t =
        (await c.one<{ id: number }>('select id from threads where task_id = $1 order by id limit 1', [task.id])) ??
        (await c.one<{ id: number }>(
          'insert into threads (system_id, title, task_id, created_by) values ($1, $2, $3, $4) returning id',
          [sys.id, task.title, task.id, from.id],
        ))
      threadId = t!.id
    } else {
      const title = (input.title ?? body.split('\n')[0]!).slice(0, 80)
      const t = await c.one<{ id: number }>('insert into threads (system_id, title, created_by) values ($1, $2, $3) returning id', [
        sys.id,
        title,
        from.id,
      ])
      threadId = t!.id
    }

    const recipients = await resolveRecipients(c, sys, from, input.to, threadId!, original?.from_agent_id ?? null)

    const msg = await c.one<{ id: number }>(
      `insert into messages (system_id, thread_id, from_agent_id, from_incarnation_id, type, body, reply_to)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [sys.id, threadId, from.id, incarnationId, type, body, original?.id ?? null],
    )
    for (const r of recipients) {
      // Владелец читает дашборд: его доставка закрывается сразу, ожидание ответа видно по самому сообщению.
      const owner = r.kind === 'owner'
      await c.q(
        `insert into deliveries (message_id, to_agent_id, state, via, delivered_at)
         values ($1, $2, $3, $4, $5)`,
        [msg!.id, r.id, owner ? 'delivered' : 'pending', owner ? 'dashboard' : null, owner ? new Date() : null],
      )
    }

    // Ответ адресата закрывает вопрос, «Мешает» или возражение.
    if (original && NEEDS_ANSWER.includes(original.type)) {
      await c.q(
        `update messages set answered_at = now()
          where id = $1 and answered_at is null
            and exists (select 1 from deliveries where message_id = $1 and to_agent_id = $2)`,
        [original.id, from.id],
      )
    }

    // Короткое сообщение само себе выжимка.
    const short = body.length <= setting(sys, 'summary_min_chars')
    await c.q(
      `insert into summaries (message_id, state, text, model, ready_at) values ($1, $2, $3, $4, $5)`,
      [msg!.id, short ? 'ready' : 'pending', short ? body.replace(/\s+/g, ' ') : null, short ? 'none' : null, short ? new Date() : null],
    )

    await emit(sys.id, 'message', { message: msg!.id, thread: threadId, type, from: from.id }, c)
    if (!short) await emit(sys.id, 'summary_pending', { message: msg!.id }, c)
    // Агент снова пишет команде: разговор с владельцем, которого он ждал, закончен.
    const waitCleared = await endOwnerWait(sys.id, from.id, c)
    return { id: msg!.id, thread: threadId!, to: recipients.map((r) => r.name), wait_cleared: waitCleared }
  }
}

async function resolveRecipients(
  c: Q,
  sys: Sys,
  from: Agent,
  to: string[] | undefined,
  threadId: number,
  replyToAuthor: number | null,
): Promise<Agent[]> {
  if (to?.length) {
    const list: Agent[] = []
    for (const name of to) {
      const a = await agentByName(sys.id, name, c)
      if (a.id !== from.id && !list.some((x) => x.id === a.id)) list.push(a)
    }
    if (!list.length) throw new HubError(400, 'Адресат совпадает с отправителем. Укажи другого агента.')
    return list
  }
  if (replyToAuthor && replyToAuthor !== from.id) {
    const a = await c.one<Agent>("select * from agents where id = $1 and status = 'active'", [replyToAuthor])
    if (a) return [a]
  }
  // Без адресата сообщение получают остальные участники ветки.
  const participants = await c.q<Agent>(
    `select distinct a.* from agents a
      where a.status = 'active' and a.id <> $2 and a.id in (
        select from_agent_id from messages where thread_id = $1 and from_agent_id is not null
        union
        select d.to_agent_id from deliveries d join messages m on m.id = d.message_id where m.thread_id = $1
      )`,
    [threadId, from.id],
  )
  if (participants.length) return participants
  // В новой ветке без адресата сообщение уходит оркестраторам.
  return c.q<Agent>("select * from agents where system_id = $1 and kind = 'orchestrator' and status = 'active' and id <> $2", [
    sys.id,
    from.id,
  ])
}

/**
 * Отмена своего сообщения. Недоставленное гасится и до адресата не дойдёт.
 * Тем, кто уже получил, уходит отдельное сообщение об отмене.
 */
export async function cancel(ctx: Ctx) {
  const { agent, inc } = await requireAgent(ctx)
  const id = Number(ctx.params.id)
  const reason = String(ctx.body?.reason ?? '').trim()
  const result = await tx(async (c) => {
    const msg = await c.one<{ id: number; thread_id: number; from_agent_id: number | null; cancelled_at: Date | null }>(
      'select id, thread_id, from_agent_id, cancelled_at from messages where id = $1 and system_id = $2 for update',
      [id, ctx.sys.id],
    )
    if (!msg) throw new HubError(404, `Нет сообщения #${id}.`)
    if (msg.cancelled_at) throw new HubError(409, `Сообщение #${id} уже отменено.`)
    if (msg.from_agent_id !== agent.id && agent.kind !== 'orchestrator') {
      throw new HubError(403, 'Отменить сообщение может его автор или оркестратор.')
    }
    await c.q('update messages set cancelled_at = now() where id = $1', [id])
    const stopped = await c.q<{ to_agent_id: number }>(
      "update deliveries set state = 'cancelled' where message_id = $1 and state = 'pending' returning to_agent_id",
      [id],
    )
    const got = await c.q<{ to_agent_id: number }>(
      `select d.to_agent_id from deliveries d join agents a on a.id = d.to_agent_id
        where d.message_id = $1 and d.state = 'delivered' and a.kind <> 'owner'`,
      [id],
    )
    let notice: number | null = null
    if (got.length) {
      const body = `Отмена сообщения #${id}.${reason ? ` ${reason}` : ''} Если уже начал по нему работу, остановись и напиши, что успел.`
      const m = await c.one<{ id: number }>(
        `insert into messages (system_id, thread_id, from_agent_id, from_incarnation_id, type, body, cancels)
         values ($1, $2, $3, $4, 'cancel', $5, $6) returning id`,
        [ctx.sys.id, msg.thread_id, agent.id, inc.id, body, id],
      )
      notice = m!.id
      for (const g of got) await c.q('insert into deliveries (message_id, to_agent_id) values ($1, $2)', [notice, g.to_agent_id])
      await c.q("insert into summaries (message_id, state, text, model, ready_at) values ($1, 'ready', $2, 'none', now())", [notice, body])
      await emit(ctx.sys.id, 'message', { message: notice, thread: msg.thread_id, type: 'cancel', from: agent.id }, c)
      await endOwnerWait(ctx.sys.id, agent.id, c)
    }
    await emit(ctx.sys.id, 'cancelled', { message: id }, c)
    return { cancelled: id, stopped_before_delivery: stopped.length, already_delivered: got.length, notice }
  })
  await ringTick(ctx.sys).catch(() => {})
  return result
}

/** Явный запрос входящих. Обычно не нужен: сообщения приносят хуки. */
export async function inbox(ctx: Ctx) {
  const { inc } = await requireAgent(ctx)
  const text = await takeDeliveries(ctx.sys, inc, 'pull')
  return { text: text ?? '[Хаб] Новых сообщений нет.' }
}

export async function read(ctx: Ctx) {
  const row = await one(
    `select m.id, m.type, m.body, m.created_at, m.reply_to, m.cancelled_at, m.answered_at,
            a.name as from_name, t.id as thread, t.title as thread_title, k.key as task,
            (select coalesce(json_agg(json_build_object('name', ra.name, 'state', d.state)), '[]')
               from deliveries d join agents ra on ra.id = d.to_agent_id where d.message_id = m.id) as to
       from messages m join threads t on t.id = m.thread_id
       left join agents a on a.id = m.from_agent_id
       left join tasks k on k.id = t.task_id
      where m.id = $1 and m.system_id = $2`,
    [Number(ctx.params.id), ctx.sys.id],
  )
  if (!row) throw new HubError(404, `Нет сообщения #${ctx.params.id}.`)
  return row
}

export async function thread(ctx: Ctx) {
  const id = Number(ctx.params.id)
  const t = await one('select id, title, task_id from threads where id = $1 and system_id = $2', [id, ctx.sys.id])
  if (!t) throw new HubError(404, `Нет ветки ${id}.`)
  const limit = Math.min(Number(ctx.query.limit ?? 30) || 30, 200)
  const messages = await q(
    `select * from (
       select m.id, m.type, m.body, m.created_at, m.reply_to, m.cancelled_at, a.name as from_name
         from messages m left join agents a on a.id = m.from_agent_id
        where m.thread_id = $1 order by m.id desc limit $2
     ) x order by id`,
    [id, limit],
  )
  return { thread: t, messages }
}
