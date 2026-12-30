import type { Ctx } from './core'
import * as agents from './agents'
import * as assumptions from './assumptions'
import * as checkpoints from './checkpoints'
import * as decisions from './decisions'
import * as heavy from './heavy'
import { handleHook } from './hooks'
import * as messages from './messages'
import * as service from './service'
import * as tasks from './tasks'
import { waitOwner } from './waits'

type Handler = (ctx: Ctx) => Promise<unknown>

// Весь API агентов в одном месте: метод, путь, обработчик.
const ROUTES: Array<[string, string, Handler]> = [
  ['POST', '/hook', handleHook],

  ['POST', '/agents/join', agents.join],
  ['GET', '/agents', agents.who],
  ['GET', '/launch', agents.launch],
  ['POST', '/launch', decisions.launchRequest],
  ['GET', '/me', agents.me],
  ['POST', '/agents/:name/retire', agents.retire],
  ['POST', '/agents/:name/expect', agents.expect],
  ['POST', '/me/doing', agents.doing],
  ['POST', '/me/sections', agents.sections],
  ['POST', '/me/wait-owner', waitOwner],
  ['POST', '/usage', agents.usage],
  ['GET', '/charter', agents.charterGet],
  ['POST', '/charter', agents.charterSet],

  ['POST', '/messages', messages.send],
  ['GET', '/inbox', messages.inbox],
  ['GET', '/messages/:id', messages.read],
  ['POST', '/messages/:id/cancel', messages.cancel],
  ['GET', '/threads/:id', messages.thread],

  ['GET', '/tasks', tasks.list],
  ['POST', '/tasks', tasks.create],
  ['GET', '/tasks/:key', tasks.show],
  ['POST', '/tasks/:key/status', tasks.setStatus],
  ['POST', '/tasks/:key/deps', tasks.dep],
  ['POST', '/tasks/:key/checks', tasks.addCheck],
  ['POST', '/tasks/:key/checks/:check', tasks.markCheck],
  ['POST', '/release', tasks.release],

  ['GET', '/decisions', decisions.list],
  ['POST', '/decisions', decisions.create],
  ['GET', '/decisions/:key', decisions.show],
  ['POST', '/decisions/:key/done', decisions.done],
  ['POST', '/decisions/:key/cancel-result', decisions.cancelResult],
  ['POST', '/decisions/:key/rolled-back', decisions.rolledBack],

  ['GET', '/assumptions', assumptions.list],
  ['POST', '/assumptions', assumptions.create],
  ['POST', '/assumptions/:id/withdraw', assumptions.withdraw],

  ['GET', '/checkpoints', checkpoints.show],
  ['POST', '/checkpoints', checkpoints.create],

  ['GET', '/heavy', heavy.list],
  ['POST', '/heavy', heavy.enqueue],
  ['GET', '/heavy/:id/wait', heavy.wait],
  ['POST', '/heavy/:id/beat', heavy.beat],
  ['POST', '/heavy/:id/finish', heavy.finish],

  ['GET', '/light', (ctx) => heavy.list(ctx, 'light')],
  ['POST', '/light', (ctx) => heavy.enqueue(ctx, 'light')],
  ['GET', '/light/:id/wait', (ctx) => heavy.wait(ctx, 'light')],
  ['POST', '/light/:id/beat', (ctx) => heavy.beat(ctx, 'light')],
  ['POST', '/light/:id/finish', (ctx) => heavy.finish(ctx, 'light')],

  ['GET', '/rings/next', service.nextRing],
  ['POST', '/summaries/next', service.nextSummary],
]

export function match(method: string, path: string): { handler: Handler; params: Record<string, string> } | null {
  const parts = path.split('/').filter(Boolean)
  for (const [m, pattern, handler] of ROUTES) {
    if (m !== method) continue
    const want = pattern.split('/').filter(Boolean)
    if (want.length !== parts.length) continue
    const params: Record<string, string> = {}
    let ok = true
    for (let i = 0; i < want.length; i++) {
      const w = want[i]!
      if (w.startsWith(':')) params[w.slice(1)] = decodeURIComponent(parts[i]!)
      else if (w !== parts[i]) {
        ok = false
        break
      }
    }
    if (ok) return { handler, params }
  }
  return null
}
