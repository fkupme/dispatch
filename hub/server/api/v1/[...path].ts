import { defineEventHandler, getHeader, getRouterParam } from 'h3'
import { HubError, type Ctx } from '../../bus/core'
import { match } from '../../bus/router'
import { fail, jsonBody, stringQuery, systemFromRequest } from '../../utils/http'

// API агентов. Запрос подписан ключом системы, сессию называют заголовки клиента hub.py.
export default defineEventHandler(async (event) => {
  try {
    const path = `/${getRouterParam(event, 'path') ?? ''}`
    const route = match(event.method, path)
    if (!route) throw new HubError(404, `Нет такого адреса: ${event.method} ${path}`)
    const ctx: Ctx = {
      sys: await systemFromRequest(event),
      params: route.params,
      body: await jsonBody(event),
      query: stringQuery(event),
      session: getHeader(event, 'x-hub-session') || null,
      appSession: getHeader(event, 'x-hub-app-session') || null,
      host: getHeader(event, 'x-hub-host') || null,
    }
    return await route.handler(ctx)
  } catch (e) {
    return fail(event, e)
  }
})
