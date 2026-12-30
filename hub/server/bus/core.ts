import { createHash, timingSafeEqual } from 'node:crypto'
import { type Q, q, one } from '../utils/db'

/** Ошибка с понятным агенту текстом: что не так и что сделать. */
export class HubError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export interface Sys {
  id: number
  slug: string
  name: string
  settings: Record<string, any>
  charter: Record<string, any>
}

export interface Agent {
  id: number
  system_id: number
  name: string
  role: string
  kind: 'owner' | 'orchestrator' | 'lead' | 'executor' | 'service'
  parent_id: number | null
  inherit: 'fork' | 'brief' | null
  status: 'active' | 'retired'
  unreachable: boolean
  /** Разделы проекта, которые ведёт агент. */
  sections: string[]
}

export interface Incarnation {
  id: number
  system_id: number
  agent_id: number | null
  cc_session_id: string
  app_session_id: string | null
  host: string | null
  state: 'working' | 'idle' | 'ended'
  compactions: number
  end_reason: string | null
  last_agent_call: { description?: string; prompt?: string; at?: string } | null
}

export interface Ctx {
  sys: Sys
  params: Record<string, string>
  body: any
  query: Record<string, string>
  /** Идентификатор сессии Claude Code, от имени которой пришёл запрос. */
  session: string | null
  appSession: string | null
  host: string | null
}

// Настройки механики: значение по умолчанию и что оно значит. Любую можно переопределить в настройках системы.
export const SETTINGS: Record<string, { value: number; about: string }> = {
  ring_after_sec: { value: 90, about: 'через сколько секунд без доставки звонить работающей сессии' },
  ring_retry_sec: { value: 60, about: 'через сколько секунд после звонка без ответа звонить снова' },
  ring_max_attempts: { value: 3, about: 'после скольких звонков без ответа агент считается недоступным' },
  provisional_limit: { value: 5, about: 'сколько временных решений оркестратора может ждать владельца одновременно' },
  heavy_max_minutes: { value: 15, about: 'через сколько минут обрывать тяжёлый прогон' },
  heavy_min_free_gb: { value: 5, about: 'сколько гигабайт на диске должно быть свободно, чтобы начать тяжёлый прогон' },
  light_max_minutes: { value: 5, about: 'через сколько минут обрывать лёгкий прогон' },
  recreate_after_compactions: { value: 6, about: 'после скольких сжатий контекста пересоздавать агента' },
  summary_min_chars: { value: 160, about: 'сообщения не длиннее этого числа знаков идут в ленту без выжимки' },
  mute_after_min: { value: 15, about: 'сколько минут без событий от работающей сессии, чтобы считать агента молчащим' },
  assume_approve_edits: { value: 3, about: 'со скольких разделов «придётся править» допущение ждёт подтверждения владельца' },
  loop_check_sec: { value: 60, about: 'раз во сколько секунд искать агентов, которые ждут друг друга по кругу' },
  checkpoint_remind_min: { value: 45, about: 'сколько минут без контрольной точки при задаче в работе, чтобы напомнить о ней' },
  agents_limit: { value: 6, about: 'сколько агентов может быть в системе одновременно, не считая владельца и служебных; меняет только владелец' },
}

/** Ступень запуска: leads или all. Единственная настройка словом, а не числом, поэтому её нет в SETTINGS. */
export const LAUNCH_STAGE = 'launch_stage'
/** Настройки, которые меняет только владелец: сам или утвердив карточку launch-request. */
export const OWNER_SETTINGS = ['agents_limit', LAUNCH_STAGE]

export function setting(sys: Pick<Sys, 'settings'>, key: string): number {
  const v = Number(sys.settings?.[key])
  return Number.isFinite(v) && v > 0 ? v : SETTINGS[key]!.value
}

// Виды действий, которые хаб знает сам. Устав может переопределить любой, кроме launch: его выполняет сам хаб.
const BUILTIN_ACTIONS: Record<string, { reversible: boolean; undo: string; verb?: string; doing?: string; done?: string }> = {
  launch: { reversible: true, undo: 'хаб вернёт прежние ступень и потолок', verb: 'Разрешить', doing: 'запускает', done: 'Разрешено' },
  assumption: { reversible: true, undo: 'допущение можно отправить на переделку' },
}

/**
 * Обратимость вида действия. Её задаёт устав системы (charter.actions), модель её не объявляет:
 * действие обратимо, только если в уставе прямо стоит reversible: true.
 */
export function actionRule(sys: Pick<Sys, 'charter'>, action: string | null | undefined): { irreversible: boolean; undo: string | null } {
  if (!action) return { irreversible: false, undo: null }
  const actions = sys.charter?.actions
  const rule = (actions && typeof actions === 'object' ? actions[action] : null) ?? BUILTIN_ACTIONS[action]
  return { irreversible: rule?.reversible !== true, undo: typeof rule?.undo === 'string' && rule.undo.trim() ? rule.undo.trim() : null }
}

/** Слова действия из устава: «Влить», «вливает», «Влито». Чего нет ни в уставе, ни у самого хаба, того нет и здесь. */
export function actionWords(
  sys: Pick<Sys, 'charter'>,
  action: string | null | undefined,
): { verb: string | null; doing: string | null; done: string | null } {
  const actions = sys.charter?.actions
  const rule = action ? ((actions && typeof actions === 'object' ? actions[action] : null) ?? BUILTIN_ACTIONS[action]) : null
  const word = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  return { verb: word(rule?.verb), doing: word(rule?.doing), done: word(rule?.done) }
}

/** Короткое название системы из устава, не длиннее SHORT_MAX знаков. */
export const SHORT_MAX = 12
export function charterShort(sys: Pick<Sys, 'charter'>): string | null {
  const raw = sys.charter?.short
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

const WORD_MAX = 40
const WORD_NAME: Record<string, string> = { verb: 'verb (подпись кнопки: «Влить»)', doing: 'doing (что делает команда: «вливает»)', done: 'done (итог: «Влито»)' }

/** Проверка части устава перед записью: то, что хаб читает сам, должно быть в понятном ему виде. */
export function checkCharterPatch(patch: Record<string, any>): void {
  if ('short' in patch && patch.short !== null && patch.short !== '') {
    if (typeof patch.short !== 'string') throw new HubError(400, 'Короткое название системы (short) — строка, например "Бронь".')
    const length = [...patch.short.trim()].length
    if (length > SHORT_MAX) {
      throw new HubError(400, `Короткое название системы «${patch.short.trim()}» длиннее ${SHORT_MAX} знаков: в нём ${length}. Сократи: оно стоит в тесных местах дашборда.`)
    }
  }
  if ('actions' in patch && patch.actions !== null) {
    const actions = patch.actions
    if (typeof actions !== 'object' || Array.isArray(actions)) {
      throw new HubError(400, 'Раздел actions — объект: вид действия и его правило, например {"merge": {"reversible": true, "undo": "откат одной командой", "verb": "Влить", "doing": "вливает", "done": "Влито"}}.')
    }
    for (const [name, rule] of Object.entries<any>(actions)) {
      if (name === 'launch') throw new HubError(400, 'Вид действия launch занят хабом: это просьба открыть запуск агентов (hub launch-request). Назови своё действие иначе.')
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new HubError(400, `Правило вида действия «${name}» — объект с полями reversible, undo, verb, doing, done.`)
      for (const key of ['verb', 'doing', 'done']) {
        const v = rule[key]
        if (v === undefined || v === null) continue
        if (typeof v !== 'string' || !v.trim()) throw new HubError(400, `У вида действия «${name}» поле ${WORD_NAME[key]} должно быть непустой строкой. Не нужно — убери поле.`)
        if ([...v.trim()].length > WORD_MAX) throw new HubError(400, `У вида действия «${name}» поле ${key} длиннее ${WORD_MAX} знаков. Это одно-два слова для кнопки и подписи.`)
      }
    }
  }
}

/** Разделы проекта из устава. Пустой список значит, что устав их не ограничивает. */
export function charterSections(sys: Pick<Sys, 'charter'>): string[] {
  const raw = sys.charter?.sections
  if (!Array.isArray(raw)) return []
  return raw.map((s) => (typeof s === 'string' ? s.trim() : typeof s?.name === 'string' ? s.name.trim() : '')).filter(Boolean)
}

/**
 * Приводит названия разделов к написанию из устава. Раздел не из устава отклоняет:
 * иначе у каждого агента был бы свой список. Устав без списка разделов ничего не ограничивает.
 */
export function knownSections(sys: Pick<Sys, 'charter'>, raw: string[]): string[] {
  const allowed = charterSections(sys)
  const out: string[] = []
  for (const item of raw) {
    let section = item.trim()
    if (!section) continue
    if (allowed.length) {
      const known = allowed.find((s) => s.toLowerCase() === section.toLowerCase())
      if (!known) throw new HubError(400, `Раздела «${section}» нет в уставе. Допустимые разделы: ${allowed.join(', ')}. Выбери из них.`)
      section = known
    }
    if (!out.some((s) => s.toLowerCase() === section.toLowerCase())) out.push(section)
  }
  return out
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(sha256(a))
  const y = Buffer.from(sha256(b))
  return timingSafeEqual(x, y)
}

export async function incarnationOf(ctx: Ctx, c: Q = { q, one }): Promise<Incarnation | null> {
  if (!ctx.session) return null
  return c.one<Incarnation>('select * from incarnations where system_id = $1 and cc_session_id = $2', [
    ctx.sys.id,
    ctx.session,
  ])
}

/** Агент, от имени которого пришла команда. Сессии, которая себя не назвала, объясняет, что делать. */
export async function requireAgent(ctx: Ctx, c: Q = { q, one }): Promise<{ agent: Agent; inc: Incarnation }> {
  if (!ctx.session) throw new HubError(400, 'Команда пришла без идентификатора сессии. Запускай её через hub.py из сессии Claude Code.')
  const inc = await incarnationOf(ctx, c)
  if (!inc || !inc.agent_id) {
    throw new HubError(409, 'Эта сессия ещё не назвала себя команде. Сначала выполни: hub join --name <имя> --role "<роль>" --kind <orchestrator|lead|executor|service>')
  }
  if (inc.end_reason === 'replaced') {
    throw new HubError(409, 'Это воплощение заменено новым и больше не пишет от имени агента. Заверши работу.')
  }
  const agent = await c.one<Agent>('select * from agents where id = $1', [inc.agent_id])
  if (!agent || agent.status !== 'active') throw new HubError(409, 'Запись агента закрыта. Обратись к оркестратору.')
  return { agent, inc }
}

export async function agentByName(sysId: number, name: string, c: Q = { q, one }): Promise<Agent> {
  const agent = await c.one<Agent>(
    "select * from agents where system_id = $1 and lower(name) = lower($2) and status = 'active'",
    [sysId, name.trim()],
  )
  if (!agent) {
    const names = await c.q<{ name: string }>(
      "select name from agents where system_id = $1 and status = 'active' order by name",
      [sysId],
    )
    throw new HubError(404, `Нет агента «${name}». Есть: ${names.map((n) => n.name).join(', ') || 'никого'}.`)
  }
  return agent
}

/** Живое воплощение агента: последнее незавершённое. */
export async function liveIncarnation(agentId: number, c: Q = { q, one }): Promise<Incarnation | null> {
  return c.one<Incarnation>(
    "select * from incarnations where agent_id = $1 and state <> 'ended' order by last_seen_at desc limit 1",
    [agentId],
  )
}

export async function ownerOf(sysId: number, c: Q = { q, one }): Promise<Agent> {
  const a = await c.one<Agent>("select * from agents where system_id = $1 and kind = 'owner' order by id limit 1", [sysId])
  if (!a) throw new HubError(500, 'У системы нет записи владельца.')
  return a
}

export function need(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new HubError(400, `Не хватает поля «${name}».`)
  return value.trim()
}

export const TYPE_LABEL: Record<string, string> = {
  note: 'сообщение',
  question: 'вопрос',
  blocker: '«Мешает»',
  proposal: 'предложение',
  objection: 'возражение',
  result: 'итог',
  cancel: 'отмена',
}

/** Типы, на которые отправитель ждёт ответа. */
export const NEEDS_ANSWER = ['question', 'blocker', 'objection']
