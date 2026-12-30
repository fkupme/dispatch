import type { Q } from '../utils/db'
import { type Agent, type Ctx, type Sys, HubError, LAUNCH_STAGE, OWNER_SETTINGS, need, requireAgent, setting } from './core'

// Ограничение запуска: сколько агентов может быть в системе и какие виды сейчас могут назвать себя команде.
// Обе настройки принадлежат владельцу. Оркестратор просит их изменить карточкой решения.

export type Stage = 'leads' | 'all'

const STAGE_WORD: Record<Stage, string> = { leads: 'только лиды', all: 'все' }

export function launchStage(sys: Pick<Sys, 'settings'>): Stage {
  return sys.settings?.[LAUNCH_STAGE] === 'all' ? 'all' : 'leads'
}

/** Что попросил оркестратор, а после утверждения ещё и что поставлено и что было раньше. */
export interface Launch {
  stage: 'all' | null
  limit: number | null
  /** Потолок в момент просьбы: по нему видно, просили поднять или опустить. */
  from?: number
  applied?: Record<string, unknown>
  before?: Record<string, unknown>
}

async function countAgents(c: Q, systemId: number): Promise<number> {
  const row = await c.one<{ n: number }>(
    "select count(*)::int as n from agents where system_id = $1 and status = 'active' and kind not in ('owner', 'service')",
    [systemId],
  )
  return row!.n
}

/** Свежие настройки под замком: одновременные запуски проверяются по очереди и не проходят потолок вместе. */
async function lockSettings(c: Q, systemId: number): Promise<Pick<Sys, 'settings'>> {
  return (await c.one<Pick<Sys, 'settings'>>('select settings from systems where id = $1 for no key update', [systemId]))!
}

/** Может ли прибавиться действующий агент этого вида. Служебных не ограничиваем: их запускает само развёртывание. */
export async function checkLaunch(c: Q, systemId: number, name: string, kind: Agent['kind']): Promise<void> {
  if (kind === 'service') return
  const sys = await lockSettings(c, systemId)
  if (kind === 'executor' && launchStage(sys) === 'leads') {
    throw new HubError(
      403,
      `Исполнитель «${name}» пока не может назвать себя команде: идёт первая ступень запуска, на ней работают только оркестратор, лиды и служебные агенты. Сначала владелец должен увидеть лидов и разрешить следующую ступень. Просит об этом оркестратор: hub launch-request "что прошу и зачем" --stage all. Не меняй вид агента, чтобы пройти: сообщи об отказе своему создателю и остановись.`,
    )
  }
  const have = await countAgents(c, systemId)
  const limit = setting(sys, 'agents_limit')
  if (have >= limit) {
    throw new HubError(
      409,
      `«${name}» не может назвать себя команде: агентов уже ${have}, потолок ${limit}. Поднять потолок может только владелец через карточку решения, её оформляет оркестратор: hub launch-request "что прошу и зачем" --limit <сколько>. Сообщи об отказе своему создателю и остановись. Если ты новое воплощение действующего агента, назови его имя и добавь --resume: оно потолок не задевает.`,
    )
  }
}

/** Сколько агентов есть, какой потолок и какая ступень: первая строка hub who. */
export async function launchState(ctx: Ctx, c: Q) {
  const agents = await countAgents(c, ctx.sys.id)
  const limit = setting(ctx.sys, 'agents_limit')
  const stage = launchStage(ctx.sys)
  return { agents, limit, stage, text: `агентов ${agents} из ${limit}, ступень: ${STAGE_WORD[stage]}` }
}

/** Проверяет просьбу оркестратора и собирает из неё карточку решения. */
export async function launchCard(ctx: Ctx, c: Q): Promise<{ agent: Agent; card: Record<string, unknown>; launch: Launch }> {
  const { agent } = await requireAgent(ctx, c)
  if (agent.kind !== 'orchestrator') throw new HubError(403, 'Просить владельца о запуске агентов может только оркестратор. Напиши ему, кого не хватает и зачем.')
  const why = need(ctx.body?.text, 'что просишь и зачем (текст)')
  const askedStage = ctx.body?.stage ?? null
  if (askedStage !== null && askedStage !== 'all') throw new HubError(400, `Ступень «${askedStage}» просить нельзя. Просят только следующую: --stage all.`)
  const askedLimit = ctx.body?.limit ?? null
  if (askedLimit !== null && !validLimit(askedLimit)) throw new HubError(400, 'Потолок (--limit) — целое число больше нуля.')

  const sys = await lockSettings(c, ctx.sys.id)
  const now = { stage: launchStage(sys), limit: setting(sys, 'agents_limit'), agents: await countAgents(c, ctx.sys.id) }
  const waiting = await c.one<{ key: string }>("select key from decisions where system_id = $1 and action = 'launch' and status = 'open' limit 1", [ctx.sys.id])
  if (waiting) throw new HubError(409, `Просьба о запуске ${waiting.key} уже ждёт владельца. Дождись ответа на неё.`)
  if (askedLimit !== null && askedLimit === now.limit) {
    throw new HubError(400, `Потолок уже ${now.limit}, просьба о ${askedLimit} ничего не изменит. Назови другое число или убери --limit.`)
  }
  // Опустить потолок тоже можно: так предел из устава начинает держать хаб, а не бумага.
  if (askedLimit !== null && askedLimit < now.agents) {
    throw new HubError(400, `В команде уже ${now.agents}, потолок ${askedLimit} поставить нельзя: он меньше числа действующих агентов. Назови число не меньше ${now.agents}.`)
  }
  // Без флагов просят следующую ступень. Если назван только потолок, ступень карточка не трогает.
  const stage = now.stage === 'leads' && (askedStage === 'all' || askedLimit === null) ? 'all' : null
  if (!stage && askedLimit === null) throw new HubError(409, `Ступень «все» уже открыта, потолок ${now.limit}. Если агентов не хватает, проси потолок: --limit <сколько>.`)

  const opens: string[] = []
  if (stage) opens.push('исполнители смогут назвать себя команде')
  if (askedLimit !== null) opens.push(`потолок агентов ${askedLimit > now.limit ? 'поднимется' : 'опустится'} с ${now.limit} до ${askedLimit}`)
  const facts = [{ label: 'Сейчас агентов', value: `${now.agents} из ${now.limit}` }]
  if (stage) facts.push({ label: 'Ступень', value: `${STAGE_WORD.leads} → ${STAGE_WORD.all}` })
  if (askedLimit !== null) facts.push({ label: 'Потолок', value: `${now.limit} → ${askedLimit}` })
  const short = [stage && 'запуск исполнителей', askedLimit !== null && `потолок ${askedLimit}`].filter(Boolean).join(' и ')
  return {
    agent,
    launch: { stage, limit: askedLimit, from: now.limit },
    card: {
      kind: 'yes',
      action: 'launch',
      yes_label: 'Разрешить',
      question: `Разрешить ${[stage && 'запуск исполнителей', askedLimit !== null && `потолок в ${askedLimit} агентов`].filter(Boolean).join(' и ')}?`,
      short: short.charAt(0).toUpperCase() + short.slice(1),
      context: `${why}\n\nЧто изменится: ${opens.join('; ')}. Хаб сделает это сам сразу после вашего «да».`,
      if_silent: `Ограничение остаётся: агентов не больше ${now.limit}, ступень: ${STAGE_WORD[now.stage]}.`,
      facts,
    },
  }
}

/**
 * Владелец сказал «да»: ставим то, о чём просили.
 * Просьбу поднять потолок не применяем, если владелец успел поднять его выше.
 * Просьбу опустить не применяем, если владелец после неё поменял потолок сам.
 */
export async function applyLaunch(c: Q, systemId: number, decisionId: number, asked: Launch): Promise<string> {
  const sys = await lockSettings(c, systemId)
  const applied: Record<string, unknown> = {}
  if (asked.stage && launchStage(sys) !== asked.stage) applied[LAUNCH_STAGE] = asked.stage
  const limitNow = setting(sys, 'agents_limit')
  const lowering = asked.limit !== null && asked.from !== undefined && asked.limit < asked.from
  if (asked.limit && (lowering ? limitNow === asked.from : asked.limit > limitNow)) applied.agents_limit = asked.limit
  const before = Object.fromEntries(Object.keys(applied).map((k) => [k, sys.settings?.[k] ?? null]))
  await c.q('update systems set settings = settings || $2::jsonb where id = $1', [systemId, JSON.stringify(applied)])
  await c.q('update decisions set launch = $2 where id = $1', [decisionId, JSON.stringify({ stage: asked.stage, limit: asked.limit, applied, before })])
  const now = { settings: { ...sys.settings, ...applied } }
  return `Хаб уже открыл запуск, отмечать выполнение не нужно. Теперь ступень: ${STAGE_WORD[launchStage(now)]}, потолок агентов: ${setting(now, 'agents_limit')}.`
}

/** Откат: возвращаем прежние значения. Настройку, которую владелец после этого поменял сам, не трогаем. */
export async function revertLaunch(c: Q, systemId: number, launch: Launch): Promise<string> {
  const sys = await lockSettings(c, systemId)
  const back = Object.fromEntries(Object.entries(launch.before ?? {}).filter(([k]) => sys.settings?.[k] === launch.applied?.[k]))
  await c.q('update systems set settings = settings || $2::jsonb where id = $1', [systemId, JSON.stringify(back)])
  const now = { settings: { ...sys.settings, ...back } }
  return `Теперь ступень: ${STAGE_WORD[launchStage(now)]}, потолок агентов: ${setting(now, 'agents_limit')}. Агенты, которые уже назвали себя, остаются, новых сверх этого не запускай.`
}

const validLimit = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

/** Владелец меняет настройки сам: опечатка в его двух настройках не должна молча превратиться в умолчание. */
export function checkOwnerSettings(patch: Record<string, unknown>): void {
  const stage = patch[LAUNCH_STAGE] ?? null
  if (stage !== null && stage !== 'leads' && stage !== 'all') throw new HubError(400, 'Ступень запуска (launch_stage): leads — только лиды, all — все. null вернёт умолчание, leads.')
  const limit = patch.agents_limit ?? null
  if (limit !== null && !validLimit(limit)) throw new HubError(400, 'Потолок агентов (agents_limit) — целое число больше нуля. null вернёт умолчание.')
}

/** Оркестратор пишет устав, но настройки владельца через него не меняются. */
export function refuseOwnerSettings(patch: Record<string, unknown>): void {
  const taken = OWNER_SETTINGS.filter((k) => k in patch)
  if (!taken.length) return
  throw new HubError(
    403,
    `${taken.join(' и ')} — ${taken.length > 1 ? 'настройки' : 'настройка'} владельца, через устав ${taken.length > 1 ? 'они не меняются' : 'она не меняется'}. Сколько агентов запускать и когда, решает владелец. Попроси его карточкой: hub launch-request "что прошу и зачем" [--stage all] [--limit <сколько>]. Остальное из этого устава тоже не записано: убери ${taken.join(' и ')} и отправь снова.`,
  )
}
