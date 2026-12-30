import { EventEmitter } from 'node:events'
import pg from 'pg'
import { type Q, q, one } from './db'

export interface HubEvent {
  id: number
  system_id: number | null
  kind: string
  ref: Record<string, unknown>
}

// Внутренняя раздача событий процесса. Наполняется из LISTEN, а не напрямую:
// так несколько экземпляров приложения видят события друг друга.
export const hubBus = new EventEmitter()
hubBus.setMaxListeners(0)

/** Пишет событие в журнал и будит подписчиков. Внутри транзакции сигнал уйдёт при фиксации. */
export async function emit(
  systemId: number | null,
  kind: string,
  ref: Record<string, unknown> = {},
  c?: Q,
): Promise<number> {
  const run = c ?? { q, one }
  const row = await run.one<{ id: number }>(
    'insert into events (system_id, kind, ref) values ($1, $2, $3) returning id',
    [systemId, kind, JSON.stringify(ref)],
  )
  const payload = JSON.stringify({ id: row!.id, system_id: systemId, kind, ref })
  // Предел полезной нагрузки NOTIFY около 8000 байт: длинное событие передаём без подробностей.
  const safe = payload.length < 7000 ? payload : JSON.stringify({ id: row!.id, system_id: systemId, kind, ref: {} })
  await run.q("select pg_notify('hub', $1)", [safe])
  return row!.id
}

let listening = false

/** Держит отдельное соединение с LISTEN и переподключается при обрыве. */
export function startListening(): void {
  if (listening) return
  listening = true
  const connect = async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
    const retry = () => {
      client.removeAllListeners()
      client.end().catch(() => {})
      setTimeout(connect, 2000)
    }
    try {
      await client.connect()
      client.on('notification', (msg) => {
        if (!msg.payload) return
        try {
          hubBus.emit('event', JSON.parse(msg.payload) as HubEvent)
        } catch {
          // Чужой или повреждённый сигнал нас не касается.
        }
      })
      client.on('error', retry)
      client.on('end', retry)
      await client.query('listen hub')
    } catch (e) {
      console.error('[events] нет соединения с базой:', (e as Error).message)
      retry()
    }
  }
  void connect()
}

/** Ждёт подходящее событие не дольше заданного времени. Возвращает false по истечении. */
export function waitEvent(match: (e: HubEvent) => boolean, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (hit: boolean) => {
      clearTimeout(timer)
      hubBus.off('event', onEvent)
      resolve(hit)
    }
    const onEvent = (e: HubEvent) => {
      if (match(e)) done(true)
    }
    const timer = setTimeout(() => done(false), ms)
    hubBus.on('event', onEvent)
  })
}
