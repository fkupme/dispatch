import type { Board, BoardAgent } from '#shared/board'
import { tx } from '../utils/db'
import { emit } from '../utils/events'
import { type Sys, setting } from './core'
import { buildBoard } from './board'
import { systemMessage } from './delivery'

// Круг ожидания: агенты ждут друг друга, и сам круг не разомкнётся. Хаб находит такие круги по тем же
// данным, что показывает доска, и один раз на состав круга пишет оркестраторам: разобрать должен он.

/** Когда систему проверяли последний раз. Живёт в памяти процесса: повторная проверка после перезапуска безвредна. */
const checkedAt = new Map<number, number>()

/**
 * Запускается таймером хаба. Систему проверяет не чаще, чем раз в loop_check_sec секунд (по умолчанию раз в минуту).
 * Доска собирается один раз на все системы, у которых подошёл срок.
 */
export async function loopTick(systems: Sys[]): Promise<void> {
  const now = Date.now()
  const due = systems.filter((s) => now - (checkedAt.get(s.id) ?? 0) >= setting(s, 'loop_check_sec') * 1000)
  if (!due.length) return
  for (const s of due) checkedAt.set(s.id, now)
  const board = await buildBoard()
  for (const sys of due) await checkLoops(sys, board)
}

/** Круги среди агентов одной системы. У агента одно ожидание, поэтому круг находится простым проходом по стрелкам. */
export function findLoops(agents: BoardAgent[]): BoardAgent[][] {
  const byId = new Map(agents.map((a) => [a.id, a]))
  const next = (a: BoardAgent): BoardAgent | null => (a.wait ? (byId.get(a.wait.to) ?? null) : null)
  const seen = new Map<string, 'path' | 'done'>()
  const loops: BoardAgent[][] = []
  for (const start of agents) {
    if (seen.has(start.id)) continue
    const path: BoardAgent[] = []
    let cur: BoardAgent | null = start
    while (cur && !seen.has(cur.id)) {
      seen.set(cur.id, 'path')
      path.push(cur)
      cur = next(cur)
    }
    // Вернулись в агента с этого же прохода: от него и до конца пути — круг.
    if (cur && seen.get(cur.id) === 'path') {
      const loop = path.slice(path.indexOf(cur))
      if (loop.length > 1) loops.push(loop)
    }
    for (const p of path) seen.set(p.id, 'done')
  }
  return loops
}

const recordId = (a: BoardAgent): number => Number(a.id.split(':').pop())
const signature = (loop: BoardAgent[]): string =>
  loop
    .map(recordId)
    .sort((x, y) => x - y)
    .join(',')

function describe(loop: BoardAgent[], nowMs: number): string {
  const byId = new Map(loop.map((a) => [a.id, a]))
  const links = loop.map((a) => {
    const minutes = Math.max(0, Math.round((nowMs - Date.parse(a.wait!.since)) / 60000))
    const why = a.wait!.why.replace(/\s+/g, ' ').trim()
    return `${a.name} ждёт ${byId.get(a.wait!.to)!.name} ${minutes < 1 ? 'меньше минуты' : `уже ${minutes} мин`}${why ? ` («${why.length > 120 ? `${why.slice(0, 119)}…` : why}»)` : ''}`
  })
  return [
    `Агенты ждут друг друга по кругу: ${links.join('; ')}.`,
    'Сами они из круга не выйдут, разобрать его должен ты, оркестратор.',
    'Реши, кто уступает или работает дальше без ответа, и сними ожидание: ответь на вопрос вместо адресата, сними блокировку задачи или переназначь её.',
  ].join(' ')
}

async function checkLoops(sys: Sys, board: Board): Promise<void> {
  const loops = findLoops(board.agents.filter((a) => a.system === sys.slug && a.kind !== 'sub'))
  const current = new Map(loops.map((l) => [signature(l), l]))
  await tx(async (c) => {
    // Два экземпляра хаба не должны написать об одном круге дважды.
    await c.q('select pg_advisory_xact_lock(hashtext($1))', [`hub:loops:${sys.id}`])
    const known = new Set((await c.q<{ members: string }>('select members from wait_loops where system_id = $1', [sys.id])).map((r) => r.members))
    // Круг распался: забываем его. Соберётся снова в том же составе — напишем ещё раз.
    const gone = [...known].filter((m) => !current.has(m))
    if (gone.length) await c.q('delete from wait_loops where system_id = $1 and members = any($2::text[])', [sys.id, gone])
    for (const [members, loop] of current) {
      if (known.has(members)) continue
      const message = await systemMessage(c, sys, describe(loop, Date.parse(board.now)), 'blocker')
      await c.q('insert into wait_loops (system_id, members, message_id) values ($1, $2, $3)', [sys.id, members, message])
      await emit(sys.id, 'wait_loop', { members: loop.map(recordId), message }, c)
    }
  })
}
