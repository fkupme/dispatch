FROM node:22-alpine AS build
WORKDIR /app
# Версию pnpm держим той же, которой записан pnpm-lock.yaml: иначе corepack возьмёт последнюю.
RUN corepack enable && corepack prepare pnpm@10.33.2 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ENV NUXT_TELEMETRY_DISABLED=1
RUN pnpm build

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/.output ./.output
# Перед стартом ждём Postgres и создаём свою базу, если её нет. Это делает сам контейнер, а не
# порядок запуска в compose: после перезагрузки машины Docker поднимает контейнеры в любом порядке,
# а хаб, который не дождался базы, не применит миграции и не включит таймер звонков.
COPY <<'EOF' ./start.mjs
import { createRequire } from 'node:module'
const pg = createRequire('/app/.output/server/index.mjs')('pg')

const url = new URL(process.env.DATABASE_URL)
const name = decodeURIComponent(url.pathname.slice(1))
// Служебная база postgres есть на сервере всегда, из неё и создаём свою.
url.pathname = '/postgres'

for (let left = 60; ; left--) {
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 3000 })
  client.on('error', () => {})
  try {
    await client.connect()
    const found = await client.query('select 1 from pg_database where datname = $1', [name])
    if (!found.rowCount) {
      await client.query(`create database ${client.escapeIdentifier(name)}`)
      console.log(`[start] создана база ${name}`)
    }
    await client.end()
    break
  } catch (e) {
    await client.end().catch(() => {})
    if (left <= 1) {
      console.error('[start] база недоступна:', e.message)
      process.exit(1)
    }
    if (left % 10 === 0) console.log('[start] жду базу:', e.message)
    await new Promise((r) => setTimeout(r, 1000))
  }
}
await import('/app/.output/server/index.mjs')
EOF
ENV NODE_ENV=production NITRO_PORT=4900
USER node
EXPOSE 4900
CMD ["node", "start.mjs"]
