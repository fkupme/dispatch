import { type H3Event, createEventStream, defineEventHandler, getRouterParam, setCookie } from 'h3'
import { HubError, sameSecret } from '../../bus/core'
import * as owner from '../../bus/owner'
import * as quality from '../../bus/quality'
import { hubBus, type HubEvent } from '../../utils/events'
import { fail, jsonBody, requireOwner, stringQuery } from '../../utils/http'

// API дашборда. Закрыт ключом владельца: заголовок Authorization или cookie после входа.
export default defineEventHandler(async (event) => {
  try {
    // await обязателен: без него отказ обработчика уйдёт мимо catch.
    return await dispatch(event)
  } catch (e) {
    return fail(event, e)
  }
})

async function dispatch(event: H3Event): Promise<unknown> {
  {
    const parts = (getRouterParam(event, 'path') ?? '').split('/').filter(Boolean).map(decodeURIComponent)
    const method = event.method
    const body = await jsonBody(event)
    const query = stringQuery(event)

    if (method === 'POST' && parts[0] === 'login') {
      const expected = process.env.HUB_OWNER_TOKEN
      if (!expected || !body?.token || !sameSecret(String(body.token), expected)) throw new HubError(401, 'Ключ владельца не подходит.')
      setCookie(event, 'hub_owner', String(body.token), { httpOnly: true, sameSite: 'strict', path: '/', maxAge: 60 * 60 * 24 * 30 })
      return { ok: true }
    }

    requireOwner(event)

    if (method === 'GET' && parts[0] === 'stream') {
      const stream = createEventStream(event)
      // Пинг сразу при подключении: иначе заголовки уходят только с первым событием, и в тихом хабе
      // дашборд до двадцати секунд считает, что связи нет.
      void stream.push({ event: 'ping', data: '{}' })
      // Событие уходит без имени: так его ловит обычный onmessage. Подробности экран берёт с доски.
      const onEvent = (e: HubEvent) => void stream.push({ data: JSON.stringify({ id: e.id, system_id: e.system_id, kind: e.kind }) })
      const ping = setInterval(() => void stream.push({ event: 'ping', data: '{}' }), 20_000)
      hubBus.on('event', onEvent)
      stream.onClosed(() => {
        clearInterval(ping)
        hubBus.off('event', onEvent)
      })
      return stream.send()
    }

    if (method === 'GET' && parts.length === 1 && parts[0] === 'board') return owner.board()
    if (method === 'POST' && parts.length === 1 && parts[0] === 'seen') return owner.seen(body)

    if (parts[0] !== 'systems') throw new HubError(404, `Нет такого адреса: ${method} /api/owner/${parts.join('/')}.`)
    if (parts.length === 1) {
      if (method === 'GET') return owner.systems()
      if (method === 'POST') return owner.createSystem(body)
    }
    const slug = parts[1]!
    const rest = parts.slice(2)
    const at = (m: string, ...p: string[]) => method === m && rest.length === p.length && p.every((x, i) => x.startsWith(':') || x === rest[i])

    if (at('DELETE')) return owner.deleteSystem(slug, body)
    if (at('GET', 'overview')) return owner.overview(slug)
    if (at('GET', 'feed')) return owner.feed(slug, query)
    if (at('POST', 'say')) return owner.say(slug, body)
    if (at('GET', 'tasks')) return owner.tasks(slug, query)
    if (at('GET', 'decisions')) return owner.decisions(slug, query)
    if (at('POST', 'decisions', ':key', 'approve')) return owner.decideAs(slug, rest[1]!, 'approve', body)
    if (at('POST', 'decisions', ':key', 'return')) return owner.decideAs(slug, rest[1]!, 'return', body)
    if (at('POST', 'decisions', ':key', 'undo')) return owner.undoDecision(slug, rest[1]!)
    if (at('POST', 'decisions', ':key', 'rollback')) return owner.rollbackDecision(slug, rest[1]!)
    if (at('POST', 'assumptions', 'review')) return owner.reviewAssumptions(slug, body)
    if (at('POST', 'assumptions', 'undo')) return owner.undoAssumptions(slug, body)
    if (at('POST', 'summaries', ':id', 'flag')) return owner.flag(slug, Number(rest[1]), body)
    if (at('GET', 'missed')) return owner.missed(slug)
    if (at('GET', 'quality')) return quality.report(slug, query)
    if (at('POST', 'token')) return owner.rotateToken(slug)
    if (at('POST', 'settings')) return owner.updateSettings(slug, body)
    throw new HubError(404, `Нет такого адреса: ${method} /api/owner/${parts.join('/')}.`)
  }
}
