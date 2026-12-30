import type { AgentState, MessageType, TaskStatus } from '#shared/board'
import type { IconName } from './icons'

/** Склонение: pl(3, 'агент', 'агента', 'агентов'). */
export const pl = (n: number, one: string, few: string, many: string): string => {
  const x = n % 100
  const y = n % 10
  return x > 10 && x < 20 ? many : y === 1 ? one : y > 1 && y < 5 ? few : many
}

/** Длительность словами: «2 ч 5 мин», для суток и больше «3 дн 4 ч». */
export const dur = (minutes: number): string => {
  const m = Math.max(0, Math.round(minutes))
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const r = m % 60
  if (d) return `${d} дн${h ? ` ${h} ч` : ''}`
  return h ? `${h} ч${r ? ` ${r} мин` : ''}` : `${r} мин`
}

/** Минут между двумя моментами. */
export const minutesBetween = (from: string | null | undefined, to: string): number =>
  from ? (Date.parse(to) - Date.parse(from)) / 60000 : 0

const two = (n: number) => String(n).padStart(2, '0')
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

/** «19:52» по местному времени. */
export const hm = (iso: string): string => {
  const d = new Date(iso)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** «27 дек». */
export const dayMonth = (iso: string): string => {
  const d = new Date(iso)
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`
}

/** Время для ленты: сегодня «19:52», в другой день «26 дек, 19:52». */
export const when = (iso: string, now: string): string => {
  const a = new Date(iso)
  const b = new Date(now)
  const same = a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  return same ? hm(iso) : `${dayMonth(iso)}, ${hm(iso)}`
}

export const firstLine = (text: string): string => text.split('\n')[0] ?? ''

/** Тип сообщения: класс из стилей макета (y-ask, y-stop…), подпись и значок. */
export const MESSAGE_TYPE: Record<MessageType, { cls: string; label: string; icon: IconName }> = {
  proposal: { cls: 'offer', label: 'предложение', icon: 'offer' },
  question: { cls: 'ask', label: 'вопрос', icon: 'ask' },
  blocker: { cls: 'stop', label: 'мешает', icon: 'stop' },
  objection: { cls: 'no', label: 'возражение', icon: 'no' },
  result: { cls: 'sum', label: 'итог', icon: 'sum' },
  cancel: { cls: 'cancel', label: 'отмена', icon: 'cancel' },
  note: { cls: 'note', label: 'сообщение', icon: 'feed' },
}

export const TASK_STATUS: Record<TaskStatus, string> = {
  BLOCKED: 'Стоит',
  RUNNING: 'В работе',
  REVIEW: 'На проверке',
  READY: 'Можно брать',
  PENDING: 'Ждёт начала',
  ACCEPTED: 'Принято',
  STALE: 'Устарело',
}

/** Порядок состояний задач в списках, как в макете. */
export const TASK_ORDER: TaskStatus[] = ['BLOCKED', 'REVIEW', 'RUNNING', 'READY', 'PENDING', 'ACCEPTED', 'STALE']

export const AGENT_STATE: Record<AgentState, string> = {
  you: 'ждёт вас',
  wait: 'ждёт своих',
  queue: 'в очереди',
  work: 'работает',
  mute: 'молчит',
  idle: 'свободен',
  end: 'закончил',
}

/** Сообщение о допущении средней ступени показывается с этой меткой вместо своего типа. */
export const ASSUMED_MESSAGE: { cls: string; label: string; icon: IconName } = { cls: 'as', label: 'решил сам', icon: 'as' }

/** Глубина, с которой допущение заденет раздел: подпись для подсказки и короткое слово. */
export const TOUCH_DEPTH: Record<'touch' | 'edit' | 'rework', { level: 1 | 2 | 3; long: string; short: string }> = {
  touch: { level: 1, long: 'раздел дополнится', short: 'дополнить' },
  edit: { level: 2, long: 'изменится часть логики', short: 'править' },
  rework: { level: 3, long: 'придётся переписать', short: 'переписать' },
}

export const ASSUMPTION_LEVEL: Record<'record' | 'inform' | 'approve', string> = {
  approve: 'Ждут вашего «да», не начаты',
  inform: 'Сделали и сообщили вам',
  record: 'Сделали и записали',
}

export const SECTIONS = [
  ['decide', 'Требует решения'],
  ['assume', 'Допущения'],
  ['feed', 'Сообщения'],
  ['agents', 'Агенты'],
  ['queues', 'Очереди и блокеры'],
  ['tasks', 'Задачи'],
  ['links', 'Связи'],
  ['quality', 'Качество'],
] as const

export type Section = (typeof SECTIONS)[number][0]
