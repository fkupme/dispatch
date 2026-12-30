import { type H3Event, getHeader, getQuery, readBody, setResponseStatus } from 'h3'
import { one } from './db'
import { HubError, type Sys, sameSecret, sha256 } from '../bus/core'

export function bearer(event: H3Event): string | null {
  const h = getHeader(event, 'authorization') ?? ''
  return h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : null
}

/** Система по её ключу. Ключ хранится только в виде хеша. */
export async function systemFromRequest(event: H3Event): Promise<Sys> {
  const token = bearer(event)
  if (!token) throw new HubError(401, 'Нет ключа системы. Проверь .claude/hub/hub.local.json.')
  const sys = await one<Sys>('select id, slug, name, settings, charter from systems where token_hash = $1', [sha256(token)])
  if (!sys) throw new HubError(401, 'Ключ системы не подходит.')
  return sys
}

export function requireOwner(event: H3Event): void {
  const expected = process.env.HUB_OWNER_TOKEN
  if (!expected || expected === 'change-me') throw new HubError(503, 'На сервере не задан HUB_OWNER_TOKEN.')
  const got = bearer(event) ?? getCookieValue(event, 'hub_owner')
  if (!got || !sameSecret(got, expected)) throw new HubError(401, 'Нужен ключ владельца.')
}

function getCookieValue(event: H3Event, name: string): string | null {
  const raw = getHeader(event, 'cookie') ?? ''
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return decodeURIComponent(v.join('='))
  }
  return null
}

export async function jsonBody(event: H3Event): Promise<any> {
  if (event.method === 'GET' || event.method === 'HEAD') return {}
  try {
    return (await readBody(event)) ?? {}
  } catch {
    throw new HubError(400, 'Тело запроса не разобрано как JSON.')
  }
}

export function stringQuery(event: H3Event): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(getQuery(event))) {
    if (v !== undefined && v !== null) out[k] = Array.isArray(v) ? String(v[0]) : String(v)
  }
  return out
}

/** Единый вид ошибки: статус и понятный текст, без внутренних подробностей. */
export function fail(event: H3Event, e: unknown): { error: string } {
  if (e instanceof HubError) {
    setResponseStatus(event, e.status)
    return { error: e.message }
  }
  console.error('[hub]', e)
  setResponseStatus(event, 500)
  return { error: 'Внутренняя ошибка хаба. Подробности в журнале сервера.' }
}
