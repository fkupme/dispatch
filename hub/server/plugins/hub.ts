import { db, q } from '../utils/db'
import { startListening } from '../utils/events'
import { ringTick } from '../bus/delivery'
import { reapLost } from '../bus/heavy'
import { loopTick } from '../bus/loops'
import type { Sys } from '../bus/core'

// При запуске: применяем миграции, подписываемся на события базы, включаем таймер звонков.
export default defineNitroPlugin(async () => {
  // Миграции применяем при каждой загрузке сервера: в разработке он перезагружается при правке
  // файлов, и новая миграция должна примениться без ручного перезапуска. Повтор безвреден.
  try {
    await migrate()
  } catch (e) {
    console.error('[hub] миграции не применены:', (e as Error).message)
    return
  }
  // Подписка и таймер нужны в одном экземпляре на процесс.
  const g = globalThis as { __hubStarted?: boolean }
  if (g.__hubStarted) return
  g.__hubStarted = true
  startListening()

  let busy = false
  setInterval(async () => {
    if (busy) return
    busy = true
    try {
      const systems = await q<Sys>('select id, slug, name, settings, charter from systems')
      for (const sys of systems) await ringTick(sys)
      await reapLost()
      // Круги ожидания ищем реже остального: не чаще раза в минуту на систему.
      await loopTick(systems)
    } catch (e) {
      console.error('[hub] таймер:', (e as Error).message)
    } finally {
      busy = false
    }
  }, 5000)
  console.log('[hub] запущен')
})

async function migrate(): Promise<void> {
  const storage = useStorage('assets:server')
  const keys = (await storage.getKeys('migrations')).filter((k) => k.endsWith('.sql')).sort()
  const client = await db().connect()
  try {
    // Один экземпляр применяет миграции, остальные ждут.
    await client.query("select pg_advisory_lock(hashtext('hub:migrate'))")
    await client.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())')
    const done = new Set((await client.query('select name from schema_migrations')).rows.map((r) => r.name as string))
    for (const key of keys) {
      const name = key.split(':').pop()!
      if (done.has(name)) continue
      const raw = await storage.getItemRaw(key)
      const sql = typeof raw === 'string' ? raw : Buffer.from(raw as Uint8Array).toString('utf8')
      await client.query('begin')
      try {
        await client.query(sql)
        await client.query('insert into schema_migrations (name) values ($1)', [name])
        await client.query('commit')
        console.log(`[hub] миграция ${name} применена`)
      } catch (e) {
        await client.query('rollback')
        throw new Error(`${name}: ${(e as Error).message}`)
      }
    }
  } finally {
    await client.query("select pg_advisory_unlock(hashtext('hub:migrate'))").catch(() => {})
    client.release()
  }
}
