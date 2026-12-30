import pg from 'pg'

// bigint приходит строкой; номера сообщений и событий в пределах безопасных целых.
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10))

let pool: pg.Pool | null = null

export function db(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL не задан')
    pool = new pg.Pool({ connectionString: url, max: 10 })
    pool.on('error', (e) => console.error('[db]', e.message))
  }
  return pool
}

export interface Q {
  q<T = any>(text: string, params?: unknown[]): Promise<T[]>
  one<T = any>(text: string, params?: unknown[]): Promise<T | null>
}

function wrap(runner: { query: (text: string, params?: any[]) => Promise<{ rows: any[] }> }): Q {
  return {
    async q(text, params = []) {
      return (await runner.query(text, params as any[])).rows
    },
    async one(text, params = []) {
      return (await runner.query(text, params as any[])).rows[0] ?? null
    },
  }
}

const root = wrap({ query: (text, params) => db().query(text, params) })

export const q = root.q
export const one = root.one

/** Выполняет функцию в одной транзакции. */
export async function tx<T>(fn: (c: Q) => Promise<T>): Promise<T> {
  const client = await db().connect()
  try {
    await client.query('begin')
    const result = await fn(wrap(client))
    await client.query('commit')
    return result
  } catch (e) {
    await client.query('rollback').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}
