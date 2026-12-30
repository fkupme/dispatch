import { q, one } from '../utils/db'
import { emit } from '../utils/events'
import { type Ctx, type Incarnation, type Sys, HubError, setting } from './core'
import { cardPoints, reminder } from './checkpoints'
import { CONTEXT_CAP, takeDeliveries, systemMessage } from './delivery'
import { ownerWaitOf } from './waits'
import { tx } from '../utils/db'

/**
 * Единая точка приёма хуков Claude Code.
 * Хук сообщает, что произошло в сессии, и получает в ответ текст для контекста модели.
 *
 * Ответ: { context?: string, block?: string }
 *   context — подложить в контекст (после инструмента, на старте, при новом запросе);
 *   block   — не дать сессии остановиться и отдать этот текст (только для события Stop).
 */
export async function handleHook(ctx: Ctx): Promise<{ context?: string; block?: string }> {
  const b = ctx.body ?? {}
  const event = String(b.event ?? '')
  if (!ctx.session) throw new HubError(400, 'Хук пришёл без идентификатора сессии.')

  const inc = await one<Incarnation & { inserted: boolean }>(
    `insert into incarnations (system_id, cc_session_id, app_session_id, host, model, cwd)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (system_id, cc_session_id) do update set
       app_session_id = coalesce(excluded.app_session_id, incarnations.app_session_id),
       host = coalesce(excluded.host, incarnations.host),
       model = coalesce(excluded.model, incarnations.model),
       cwd = coalesce(excluded.cwd, incarnations.cwd),
       last_seen_at = now()
     returning *, (xmax = 0) as inserted`,
    [ctx.sys.id, ctx.session, ctx.appSession, ctx.host, b.model ?? null, b.cwd ?? null],
  )
  if (!inc) throw new HubError(500, 'Не удалось записать сессию.')
  const replaced = inc.end_reason === 'replaced'
  const subagent: string | null = b.agent_id ? String(b.agent_id) : null

  switch (event) {
    case 'SessionStart': {
      if (replaced) return { context: '[Хаб] Это воплощение заменено новым. Не пиши от имени агента и заверши работу.' }
      await wake(inc)
      if (b.source === 'compact') inc.compactions = await countCompaction(ctx.sys, inc)
      // Карточка и входящие уходят одним текстом и делят один предел: под входящие оставляем место заранее.
      const pending = inc.agent_id
        ? await one<{ n: number }>(
            `select count(*)::int as n from deliveries d join messages m on m.id = d.message_id
              where d.to_agent_id = $1 and d.state = 'pending' and m.cancelled_at is null`,
            [inc.agent_id],
          )
        : null
      const reserve = pending?.n ? Math.min(5000, Math.max(2000, pending.n * 450)) : 0
      const card = await stateCard(ctx.sys, inc, { cap: CONTEXT_CAP - reserve })
      const inbox = await takeDeliveries(ctx.sys, inc, 'start', Math.max(reserve, CONTEXT_CAP - card.length - 2))
      return { context: [card, inbox].filter(Boolean).join('\n\n') }
    }

    case 'UserPromptSubmit': {
      if (replaced) return {}
      await wake(inc)
      // Ход начал человек, а не другая сессия и не приложение: по этим событиям экран качества считает участие владельца.
      if (b.prompt_from === 'owner') await emit(ctx.sys.id, 'owner_prompt', { agent: inc.agent_id, incarnation: inc.id })
      const inbox = await takeDeliveries(ctx.sys, inc, 'prompt')
      return inbox ? { context: inbox } : {}
    }

    case 'PreToolUse': {
      if (b.tool_name === 'Skill' && b.skill) await recordSkill(ctx.sys, inc, subagent, String(b.skill))
      // Запоминаем поручение субагенту: событие его старта придёт следом и описания не несёт.
      if ((b.tool_name === 'Agent' || b.tool_name === 'Task') && !subagent) {
        await q('update incarnations set last_agent_call = $2 where id = $1', [
          inc.id,
          JSON.stringify({
            description: String(b.description ?? '').slice(0, 300),
            prompt: String(b.prompt ?? '').slice(0, 300),
            at: new Date().toISOString(),
          }),
        ])
      }
      return {}
    }

    case 'PostToolUse': {
      // Сообщения получает основная сессия. Субагенту они не адресуются.
      if (subagent || replaced) return {}
      await wake(inc)
      const inbox = await takeDeliveries(ctx.sys, inc, 'tool')
      const context = [inbox, await reminder(ctx.sys, inc)].filter(Boolean).join('\n\n')
      return context ? { context } : {}
    }

    case 'SubagentStart': {
      if (!subagent) return {}
      const call = inc.last_agent_call
      const fresh = call?.at && Date.now() - Date.parse(call.at) < 60_000
      const task = inc.agent_id
        ? await one<{ id: number }>(
            "select id from tasks where owner_id = $1 and status = 'RUNNING' order by updated_at desc limit 1",
            [inc.agent_id],
          )
        : null
      await q(
        `insert into subagent_runs (incarnation_id, cc_agent_id, agent_type, description, brief, task_id)
         values ($1, $2, $3, $4, $5, $6) on conflict (incarnation_id, cc_agent_id) do nothing`,
        [inc.id, subagent, b.agent_type ?? null, (fresh && call!.description) || null, (fresh && call!.prompt) || null, task?.id ?? null],
      )
      await q('update incarnations set last_agent_call = null where id = $1', [inc.id])
      await emit(ctx.sys.id, 'subagent', { incarnation: inc.id, agent: inc.agent_id, sub: subagent, state: 'start' })
      return {}
    }

    case 'SubagentStop': {
      if (!subagent) return {}
      // Итог помощника: последнее, что он сообщил родителю. Клиент присылает его уже обрезанным.
      const outcome = typeof b.last_assistant_message === 'string' ? b.last_assistant_message.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
      await q(
        `update subagent_runs set ended_at = coalesce(ended_at, now()), outcome = coalesce(nullif($3, ''), outcome)
          where incarnation_id = $1 and cc_agent_id = $2`,
        [inc.id, subagent, outcome],
      )
      await emit(ctx.sys.id, 'subagent', { incarnation: inc.id, agent: inc.agent_id, sub: subagent, state: 'stop' })
      return {}
    }

    case 'Stop': {
      if (replaced) return {}
      if (Number.isFinite(Number(b.context_tokens))) {
        await q('update incarnations set context_tokens = $2 where id = $1', [inc.id, Math.round(Number(b.context_tokens))])
      }
      // Размер контекста на первом ходе сессии запоминаем один раз: это цена входа, до любой работы.
      if (Number(b.context_base) > 0) {
        await q('update incarnations set context_base = coalesce(context_base, $2) where id = $1', [inc.id, Math.round(Number(b.context_base))])
      }
      // Есть входящие: не даём уйти в простой и отдаём их сейчас.
      const inbox = await takeDeliveries(ctx.sys, inc, 'stop')
      if (inbox) return { block: inbox }
      await q("update incarnations set state = 'idle', last_stop_at = now() where id = $1 and state <> 'ended'", [inc.id])
      if (inc.state !== 'idle') await emit(ctx.sys.id, 'agent_state', { agent: inc.agent_id, incarnation: inc.id, state: 'idle' })
      return {}
    }

    case 'SessionEnd': {
      await q("update incarnations set state = 'ended', ended_at = now(), end_reason = coalesce(end_reason, $2) where id = $1", [
        inc.id,
        String(b.reason ?? 'ended'),
      ])
      await emit(ctx.sys.id, 'agent_state', { agent: inc.agent_id, incarnation: inc.id, state: 'ended' })
      return {}
    }

    default:
      return {}
  }
}

/** Сессия снова работает: снимаем простой. Завершённую сессию, которая ожила, тоже возвращаем. */
async function wake(inc: Incarnation): Promise<void> {
  if (inc.state === 'working') return
  await q("update incarnations set state = 'working', ended_at = null, end_reason = null where id = $1", [inc.id])
  await emit(inc.system_id, 'agent_state', { agent: inc.agent_id, incarnation: inc.id, state: 'working' })
}

async function recordSkill(sys: Sys, inc: Incarnation, subagent: string | null, skill: string): Promise<void> {
  const run = subagent
    ? await one<{ id: number }>('select id from subagent_runs where incarnation_id = $1 and cc_agent_id = $2', [inc.id, subagent])
    : null
  await q('insert into skill_loads (incarnation_id, subagent_run_id, skill) values ($1, $2, $3)', [inc.id, run?.id ?? null, skill])
  await emit(sys.id, 'skill', { agent: inc.agent_id, incarnation: inc.id, skill, sub: subagent })
}

/** Считает сжатие и возвращает новое число: карточка состояния после сжатия должна показать его, а не прежнее. */
async function countCompaction(sys: Sys, inc: Incarnation): Promise<number> {
  const row = await one<{ compactions: number }>(
    'update incarnations set compactions = compactions + 1 where id = $1 returning compactions',
    [inc.id],
  )
  const n = row?.compactions ?? 0
  await emit(sys.id, 'compaction', { agent: inc.agent_id, incarnation: inc.id, count: n })
  // Порог пройден ровно сейчас: один раз сообщаем оркестратору, что агента пора пересоздать.
  if (inc.agent_id && n === setting(sys, 'recreate_after_compactions')) {
    const agent = await one<{ name: string; kind: string }>('select name, kind from agents where id = $1', [inc.agent_id])
    if (agent && agent.kind !== 'service') {
      await tx((c) =>
        systemMessage(
          c,
          sys,
          `Агент ${agent.name} сжал контекст ${n} раз, это порог устава. Заменять ли его, решаешь ты, владельца об этом не спрашивай. Держит правила и задачу — оставь. Теряет — дай дойти до границы куска и записать контрольную точку, новую сессию запусти в ближайший ход владельца: hub join --name "${agent.name}" --resume.`,
        ),
      )
    }
  }
  return n
}

/**
 * Карточка состояния: что агент должен знать о себе после старта или сжатия контекста. Не длиннее cap знаков.
 * full — ответ на hub me: о пустом сказано явно, иначе его не отличить от сбоя. В контекст на старте пустое не идёт.
 */
export async function stateCard(sys: Sys, inc: Incarnation, { cap = CONTEXT_CAP, full = false } = {}): Promise<string> {
  if (!inc.agent_id) {
    return [
      `[Хаб] Этот проект ведёт команда агентов «${sys.name}». Их связь идёт через хаб: сервис проекта, настройки лежат в .claude/hub.`,
      'Эта сессия себя команде ещё не назвала. Если тебя создали как агента команды, назови себя один раз:',
      'python3 .claude/hub/hub.py join --name <имя> --role "<роль>" --kind <orchestrator|lead|executor|service> [--parent <имя создателя>] [--inherit fork|brief]',
      'Это не вход и не авторизация: команда только сообщает коллегам твоё имя и роль.',
      'Правила работы: .claude/hub/AGENT.md. Если ты не агент команды, ничего не делай.',
    ].join('\n')
  }
  const agent = await one<{ name: string; role: string; kind: string; sections: string[]; parent: string | null }>(
    'select a.name, a.role, a.kind, a.sections, p.name as parent from agents a left join agents p on p.id = a.parent_id where a.id = $1',
    [inc.agent_id],
  )
  const tasks = await q<{ key: string; status: string; title: string }>(
    "select key, status, title from tasks where owner_id = $1 and status not in ('ACCEPTED') order by updated_at desc limit 12",
    [inc.agent_id],
  )
  const owed = await q<{ id: number; from_name: string | null; type: string; body: string }>(
    `select m.id, a.name as from_name, m.type, m.body
       from messages m join deliveries d on d.message_id = m.id and d.to_agent_id = $1
       left join agents a on a.id = m.from_agent_id
      where m.type = any($2) and m.answered_at is null and m.cancelled_at is null and d.state = 'delivered'
      order by m.id limit 10`,
    [inc.agent_id, ['question', 'blocker', 'objection']],
  )
  const waiting = await q<{ id: number; names: string }>(
    `select m.id, string_agg(a.name, ', ') as names
       from messages m join deliveries d on d.message_id = m.id join agents a on a.id = d.to_agent_id
      where m.from_agent_id = $1 and m.type = any($2) and m.answered_at is null and m.cancelled_at is null
      group by m.id order by m.id limit 10`,
    [inc.agent_id, ['question', 'blocker', 'objection']],
  )
  // Допущения, которые ждут владельца: после сжатия контекста агент не должен забыть, что начинать нельзя.
  const held = await q<{ key: string; text: string }>(
    `select d.key, s.text from assumptions s join decisions d on d.id = s.decision_id
      where s.agent_id = $1 and s.status = 'open' and d.status = 'open' order by s.id limit 10`,
    [inc.agent_id],
  )
  // Просьбы владельца об отмене, на которые оркестратор ещё не ответил.
  const cancels =
    agent?.kind === 'orchestrator'
      ? await q<{ key: string }>("select key from decisions where system_id = $1 and cancel_state = 'sent' order by id", [sys.id])
      : []
  // Просьбы владельца откатить выполненное: оркестратор откатывает и отмечает.
  const rollbacks =
    agent?.kind === 'orchestrator'
      ? await q<{ key: string }>("select key from decisions where system_id = $1 and rollback_state = 'sent' order by id", [sys.id])
      : []
  const ownerWait = await ownerWaitOf(inc.agent_id)
  const brief = (s: string) => s.replace(/\s+/g, ' ').slice(0, 90)
  const lines = [
    `[Хаб] Ты — ${agent?.name} (${agent?.role || agent?.kind}), система «${sys.name}». Сжатий контекста у этой сессии: ${inc.compactions}.`,
  ]
  if (agent?.sections?.length) lines.push(`Ты ведёшь разделы: ${agent.sections.join(', ')}. По ним коллеги находят, кому писать.`)
  // Кому задавать вопросы. Правило из брифа теряется первым, а эту строку агент получает при каждом входе и после сжатия.
  if (agent?.kind === 'orchestrator') {
    lines.push(
      'Вопросы владельцу задаёшь только ты. Просьбы команды к нему собирай в один список, а не отправляй его по чатам агентов.',
      'Владельцу пиши, когда нужно его решение, пройдена веха или сломалось то, что меняет срок. Вопрос задаёшь один раз и не повторяешь в каждом сообщении. Остальные ходы заканчивай одной строкой без обращения к нему.',
      'То, на что владелец дал слово в твоём чате, выполняешь ты сам в том же ходе: в чате исполнителя его «да» не действует. Не проси его о том, что можешь сделать сам.',
      'После сжатия перечитай раздел «Работа» в .claude/hub/ORCHESTRATOR.md.',
    )
  } else if (agent && agent.kind !== 'service') {
    lines.push(
      `Владельцу не пиши ни в своём чате, ни окном с вопросом: он читает чат оркестратора и дашборд. Вопрос задай тому, кто тебя создал${agent.parent ? ` (${agent.parent})` : ''}: hub say "…" --to "${agent.parent ?? 'имя оркестратора'}" --type question.`,
    )
  }
  // Память команды из устава: что лежит вне сессий и откуда это перечитать после сжатия.
  const memory = Array.isArray(sys.charter?.memory) ? (sys.charter.memory as Array<Record<string, unknown>>).slice(0, 10) : []
  if (memory.length) {
    lines.push(
      'Память команды, перечитай своё после сжатия контекста:',
      ...memory.map((m) => `- ${String(m.what ?? '').slice(0, 60)}: ${String(m.where ?? '').slice(0, 120)}${m.owner ? ` · хозяин ${String(m.owner).slice(0, 40)}` : ''}`),
    )
  }
  // Контрольные точки встают сразу после задач и занимают место, которое осталось от остальной карточки.
  let pointsAt = lines.length
  if (tasks.length) pointsAt = lines.push('Твои задачи:', ...tasks.map((t) => `- ${t.key} ${t.status} — ${t.title.slice(0, 200)}`))
  else if (full) pointsAt = lines.push('Открытых задач у тебя нет.')
  if (owed.length) lines.push('От тебя ждут ответа:', ...owed.map((m) => `- #${m.id} от ${m.from_name ?? 'хаба'}: ${brief(m.body)}`))
  if (ownerWait) lines.push(`Ты отмечен ждущим владельца: «${ownerWait.text}». Дождался — сними отметку: hub wait-owner --clear.`)
  if (waiting.length) lines.push('Ты ждёшь ответа:', ...waiting.map((m) => `- #${m.id} → ${m.names}`))
  if (full) {
    const more = await quietFacts(inc.agent_id)
    if (more.unseen) lines.push(`Новых входящих, которых ты ещё не видел: ${more.unseen}. Забрать: hub inbox.`)
    else if (!owed.length) lines.push('От тебя никто не ждёт ответа.')
    const cards = more.decisions.filter((d) => !held.some((h) => h.key === d.key))
    if (cards.length) lines.push('Ждут решения владельца:', ...cards.map((d) => `- ${d.key}: ${brief(d.question)}`))
    const blocked = tasks.some((t) => t.status === 'BLOCKED')
    if (!ownerWait && !waiting.length && !held.length && !cards.length && !blocked) lines.push('Ты никого не ждёшь.')
  }
  if (held.length) {
    lines.push('Ждут подтверждения владельца, по ним не начинай:', ...held.map((h) => `- ${h.key}: ${brief(h.text)}`))
  }
  if (cancels.length) {
    lines.push(
      'Владелец просит отменить решения, сообщи исход (hub decision cancel-result <ключ> in-time|too-late):',
      ...cancels.map((c) => `- ${c.key}`),
    )
  }
  if (rollbacks.length) {
    lines.push('Владелец просит откатить выполненные решения, откати и отметь (hub decision rolled-back <ключ>):', ...rollbacks.map((r) => `- ${r.key}`))
  }
  lines.push('Правила работы с хабом: .claude/hub/AGENT.md. Команды: python3 .claude/hub/hub.py help.')
  const points = await cardPoints(inc, Math.max(1000, cap - lines.join('\n').length - 1))
  if (full && !points.length) points.push('Контрольной точки нет. Записать: hub checkpoint --done "что сделано" --next "следующий шаг".')
  lines.splice(pointsAt, 0, ...points)
  return lines.join('\n')
}

/** Что нужно знать, прежде чем сказать агенту «никто не ждёт» и «ты никого не ждёшь». */
async function quietFacts(agentId: number): Promise<{ unseen: number; decisions: Array<{ key: string; question: string }> }> {
  const [unseen, decisions] = await Promise.all([
    one<{ n: number }>(
      `select count(*)::int as n from deliveries d join messages m on m.id = d.message_id
        where d.to_agent_id = $1 and d.state = 'pending' and m.cancelled_at is null`,
      [agentId],
    ),
    q<{ key: string; question: string }>(
      `select d.key, coalesce(d.short, d.question) as question from decisions d
        where d.status = 'open' and (d.created_by = $1 or exists (
          select 1 from decision_blocks b join tasks t on t.id = b.task_id
           where b.decision_id = d.id and t.owner_id = $1 and t.status not in ('ACCEPTED', 'STALE')))
        order by d.id limit 10`,
      [agentId],
    ),
  ])
  return { unseen: unseen?.n ?? 0, decisions }
}
