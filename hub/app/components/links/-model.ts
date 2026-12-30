// Данные экрана «Связи» в удобном для сцены виде и состояние команды на любую минуту.
// Время здесь — минуты от начала эпохи (дробные): так его удобно вычитать и двигать ползунком.
// Имя файла начинается с дефиса, чтобы Nuxt не принял его за компонент.
import type { AgentRef, AgentSegment, AgentState, BoardAgent, BoardThread, WaitTarget } from '#shared/board'
import { messageGist } from '~/components/ui/MessageItem.vue'
import { ASSUMED_MESSAGE, MESSAGE_TYPE, dur, hm } from '~/utils/format'

export type NodeId = AgentRef | 'you'

export const toMinutes = (iso: string): number => Date.parse(iso) / 60000
export const toIso = (minutes: number): string => new Date(minutes * 60000).toISOString()
export const clockOf = (minutes: number): string => hm(toIso(minutes))
export const linksPath = (id: AgentRef): string => `/links/${encodeURIComponent(id)}`

/** Агент, каким его видит сцена: без лишних полей и с разобранным временем, чтобы не разбирать даты на каждом кадре. */
export interface SceneAgent {
  id: AgentRef
  system: string
  name: string
  kind: BoardAgent['kind']
  parent: AgentRef | null
  inherit: BoardAgent['inherit']
  doing: string
  state: AgentState
  born: number
  ended: number | null
  /** Последний признак жизни: от него считаем, сколько агент молчит. */
  heard: number | null
  /** Конец цепочки ожидания — владелец. */
  endsAtOwner: boolean
  wait: { to: WaitTarget; since: number } | null
  segments: Array<{ from: number; to: number; kind: AgentSegment['kind'] }>
}

export function toSceneAgent(a: BoardAgent, endsAtOwner: boolean): SceneAgent {
  const heard = a.lastSeen ?? a.lastSaid
  return {
    id: a.id,
    system: a.system,
    name: a.name,
    kind: a.kind,
    parent: a.parent,
    inherit: a.inherit,
    doing: a.doing ?? '',
    state: a.state,
    born: toMinutes(a.born),
    ended: a.ended ? toMinutes(a.ended) : null,
    heard: heard ? toMinutes(heard) : null,
    endsAtOwner,
    wait: a.wait ? { to: a.wait.to, since: toMinutes(a.wait.since) } : null,
    segments: a.segments.map((s) => ({ from: toMinutes(s.from), to: s.to ? toMinutes(s.to) : Infinity, kind: s.kind })),
  }
}

/** Какую минуту показывает карта. */
export interface Moment {
  t: number
  /** Показываем настоящее: состояние берём готовым с доски, а не из отрезков. */
  live: boolean
  /** Порог «молчит», минут. */
  muteAfter: number
}
export interface StateAt {
  kind: AgentState
  since: number
}

const SEGMENT_STATE: Record<AgentSegment['kind'], AgentState> = { w: 'work', i: 'idle', a: 'wait', q: 'queue', y: 'you' }
const stateOfWait = (to: WaitTarget): AgentState => (to === 'you' ? 'you' : to === 'queue' ? 'queue' : 'wait')

/** Состояние агента на выбранную минуту. null — тогда его ещё не было. */
export function stateAt(a: SceneAgent, m: Moment): StateAt | null {
  const { t } = m
  if (m.live) {
    if (a.state === 'end') return { kind: 'end', since: a.ended ?? t }
    if (a.state === 'mute') return { kind: 'mute', since: a.heard ?? t }
    return { kind: a.state, since: a.wait?.since ?? t }
  }
  if (t < a.born) return null
  if (a.ended !== null && t >= a.ended) return { kind: 'end', since: a.ended }
  // Молчания в отрезках нет. Но если агент молчит сейчас, известно, с какой минуты: порог после последнего события.
  if (a.state === 'mute' && a.heard !== null && t >= a.heard + m.muteAfter) return { kind: 'mute', since: a.heard }
  const s = a.segments.find((x) => t >= x.from && t < x.to)
  if (!s) return { kind: 'idle', since: t }
  const kind = SEGMENT_STATE[s.kind]
  // Отрезок обрезан сутками, а у нынешнего ожидания начало известно точно.
  const lasting = s.to === Infinity && a.wait && a.wait.since <= t && stateOfWait(a.wait.to) === kind
  return { kind, since: lasting && a.wait ? a.wait.since : s.from }
}

/** Стоит: ждёт кого-то, стоит в очереди или молчит. Таких карта поднимает на мачте. */
export const stands = (k: AgentState): boolean => k === 'you' || k === 'wait' || k === 'queue' || k === 'mute'

/** Сколько минут закончивший ещё виден: за это время он постепенно гаснет. */
export const FADE_MIN = 120
export function isShown(a: SceneAgent, m: Moment): boolean {
  const z = stateAt(a, m)
  return z !== null && !(z.kind === 'end' && m.t - z.since > FADE_MIN)
}

/**
 * Кого агент ждёт на выбранную минуту. Нить к владельцу видна и в прошлом. Коллегу знаем только
 * у ожидания, которое длится до сих пор: в отрезках прошлого адресата нет.
 */
export function waitTarget(a: SceneAgent, z: StateAt, m: Moment): NodeId | null {
  if (z.kind === 'you') return 'you'
  if (z.kind !== 'wait' || !a.wait || a.wait.to === 'queue' || a.wait.to === 'you' || a.wait.since > m.t) return null
  return a.wait.to
}

/** Состояние словами, как в карточке агента. */
export function stateTitle(z: StateAt, t: number): string {
  const long = dur(t - z.since)
  switch (z.kind) {
    case 'work':
      return 'Работает'
    case 'end':
      return `Закончил в ${clockOf(z.since)}`
    case 'you':
      return `Ждёт вас ${long}`
    case 'wait':
      return `Ждёт своих ${long}`
    case 'queue':
      return `В очереди ${long}`
    case 'mute':
      return `Молчит ${long}`
    default:
      return 'Свободен'
  }
}

/** Сообщение на карте. */
export interface SceneMessage {
  id: number
  thread: number
  at: number
  iso: string
  /** null — сообщение самого хаба: в ленте оно есть, а по карте лететь ему неоткуда. */
  from: NodeId | null
  to: NodeId[]
  /** Класс и подпись типа. */
  cls: string
  label: string
  gist: string
}

/** Один адресат — одна дуга: сообщение двоим рисуется дважды. */
export interface Talk {
  at: number
  from: NodeId
  to: NodeId
  cls: string
  label: string
}

/** Сообщения веток от старых к новым. Отменённые и те, что хаб никому не доставлял, на карту не попадают. */
export function toSceneMessages(threads: BoardThread[]): SceneMessage[] {
  return threads
    .flatMap((t) =>
      t.messages
        .filter((m) => !m.cancelled && m.to.length > 0)
        .map((m): SceneMessage => {
          const type = m.assumption !== null ? ASSUMED_MESSAGE : MESSAGE_TYPE[m.type]
          return {
            id: m.id,
            thread: t.id,
            at: toMinutes(m.at),
            iso: m.at,
            from: m.from,
            to: [...m.to],
            cls: type.cls,
            label: type.label,
            gist: messageGist(m),
          }
        }),
    )
    .sort((a, b) => a.at - b.at || a.id - b.id)
}

export function toTalks(messages: SceneMessage[]): Talk[] {
  return messages.flatMap((m) => {
    const { from } = m
    return from === null ? [] : m.to.filter((to) => to !== from).map((to): Talk => ({ at: m.at, from, to, cls: m.cls, label: m.label }))
  })
}

/** Пара собеседников без направления. */
export const pairKey = (a: NodeId, b: NodeId): string => [a, b].sort().join('|')

/** Спор между двумя: с какой минуты и до какой. */
export interface Fight {
  pair: string
  from: number
  to: number
}

export function toFights(threads: BoardThread[]): Fight[] {
  return threads.flatMap((t) => {
    if (!t.dispute) return []
    const find = (id: number | null) => t.messages.find((m) => m.id === id)
    const objection = find(t.dispute.objection)
    if (!objection?.from) return []
    // Возражение без ссылки на сообщение считаем спором с его первым адресатом.
    const other = find(t.dispute.against)?.from ?? objection.to[0]
    if (!other || other === objection.from) return []
    const end = find(t.dispute.ended)
    return [{ pair: pairKey(objection.from, other), from: toMinutes(objection.at), to: end ? toMinutes(end.at) : Infinity }]
  })
}
