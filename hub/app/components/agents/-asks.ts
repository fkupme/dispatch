// Вопросы владельцу, которые агент держит, продолжая работать: общее для графика и карточки.
// Имя файла начинается с дефиса, чтобы Nuxt не принял его за компонент.
import type { RouteLocationRaw } from 'vue-router'
import type { BoardAgent } from '#shared/board'

export type Ask = BoardAgent['asks'][number]

/**
 * Вопросы агента помимо того, из-за которого он стоит сам: тот уже показан как ожидание,
 * и рядом с ним остальные считаются словом «ещё». У закончившего агента вопросов не показываем.
 * Повторяет asks из макета (docs/design/mockup.js).
 */
export const heldAsks = (a: BoardAgent): Ask[] =>
  a.state === 'end' ? [] : a.asks.filter((q) => !(a.wait?.to === 'you' && a.wait.ref === q.key))

/** Адрес карточки решения. Систему передаём в адресе: ключи разных систем могут совпасть. */
export const decidePath = (system: string, key: string): RouteLocationRaw => ({
  path: `/decide/${encodeURIComponent(key)}`,
  query: { s: system },
})
