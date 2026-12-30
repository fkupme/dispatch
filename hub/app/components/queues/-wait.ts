import type { AgentRef, BoardAgent } from '#shared/board'

// Правило про круги ожидания, общее для экрана очередей и карточки задачи.
// Имя файла начинается с дефиса, чтобы Nuxt не принял его за компонент.

/**
 * Круг, в который упирается цепочка ожидания агента: его участники по порядку ожидания.
 * Сам агент может в круг не входить, а стоять следом. Цепочка где-то заканчивается — null.
 */
export function knotOf(a: BoardAgent, find: (id: AgentRef) => BoardAgent | undefined): BoardAgent[] | null {
  const path: BoardAgent[] = []
  let x: BoardAgent | undefined = a
  while (x?.wait && x.wait.to !== 'you' && x.wait.to !== 'queue') {
    const at = path.indexOf(x)
    if (at >= 0) return path.slice(at)
    path.push(x)
    x = find(x.wait.to)
  }
  return null
}
