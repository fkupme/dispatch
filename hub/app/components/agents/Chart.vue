<script setup lang="ts">
import type { AgentSegment, BoardAgent } from '#shared/board'
import { AGENT_STATE, dur, minutesBetween, pl, when } from '~/utils/format'
import { decidePath, heldAsks } from './-asks'

// График агентов по времени, как у поездного диспетчера: строка на агента, ветка от родителя.
// Разметка, классы и расчёт координат повторяют vAgents из принятого макета (docs/design/mockup.js).
const props = defineProps<{
  /** Агенты в порядке обхода дерева и глубина каждого. */
  rows: Array<{ agent: BoardAgent; level: number }>
  current: BoardAgent | null
}>()
const range = defineModel<'day' | 'gone'>('range', { required: true })

const { board, name, systemName, decision } = useBoard()

const RANGES = [
  ['day', 'Весь день'],
  ['gone', 'Без вас'],
] as const

/** Высота строки агента и строки с названием системы, как в макете. */
const ROW = 30
const GROUP = 26
const DAY_MS = 24 * 60 * 60_000

// ---------- окно времени ----------
const nowIso = computed(() => board.value?.now ?? new Date().toISOString())
const nowMs = computed(() => Date.parse(nowIso.value))
const seenMs = computed(() => (board.value?.seenAt ? Date.parse(board.value.seenAt) : null))
// Отрезки приходят только за последние сутки, поэтому «Без вас» не уходит дальше суток назад.
// Пока владелец ни разу не отметил просмотр, оба диапазона показывают сутки.
const fromMs = computed(() => {
  const dayAgo = nowMs.value - DAY_MS
  return range.value === 'gone' && seenMs.value !== null ? Math.max(seenMs.value, dayAgo) : dayAgo
})
// Владелец только что отметил просмотр — окно «Без вас» почти пустое, но делить на ноль нельзя.
const spanMs = computed(() => Math.max(60_000, nowMs.value - fromMs.value))
const px = (t: number): number => Math.max(0, Math.min(100, ((t - fromMs.value) / spanMs.value) * 100))
const clock = (ms: number): string => when(new Date(ms).toISOString(), nowIso.value)

// Метки часов. В макете шаг 2 часа на двенадцать часов и час на четыре: около шести меток на окно.
// Окно здесь бывает до суток, поэтому шаг подбираем под ту же густоту, иначе подписи наедут друг на друга.
const ticks = computed(() => {
  const hours = spanMs.value / 3_600_000
  const step = [1, 2, 3, 4, 6].find((s) => hours / s <= 7) ?? 12
  const out: Array<{ left: number; label: string }> = []
  const d = new Date(fromMs.value)
  if (d.getMinutes() || d.getSeconds() || d.getMilliseconds()) d.setHours(d.getHours() + 1, 0, 0, 0)
  for (; d.getTime() < nowMs.value; d.setHours(d.getHours() + 1)) {
    if (d.getHours() % step === 0) out.push({ left: px(d.getTime()), label: `${d.getHours()}:00` })
  }
  return out
})

// ---------- строки ----------
interface Head {
  kind: 'head'
  key: string
  system: string
  y: number
}
interface Line {
  kind: 'line'
  key: string
  agent: BoardAgent
  level: number
  y: number
}

const layout = computed(() => {
  const items: Array<Head | Line> = []
  const pos = new Map<string, number>()
  let y = 0
  let system: string | null = null
  for (const { agent, level } of props.rows) {
    if (agent.system !== system) {
      system = agent.system
      items.push({ kind: 'head', key: `s-${system}-${y}`, system, y })
      y += GROUP
    }
    pos.set(agent.id, y)
    items.push({ kind: 'line', key: agent.id, agent, level, y })
    y += ROW
  }
  return { items, pos, height: y }
})
const heads = computed(() => layout.value.items.filter((i): i is Head => i.kind === 'head'))
const lines = computed(() => layout.value.items.filter((i): i is Line => i.kind === 'line'))
const currentY = computed(() => (props.current ? layout.value.pos.get(props.current.id) : undefined))

// ---------- отрезки ----------
/** Виды отрезков: к видам контракта добавлено «молчит» (m), его сервер не присылает. */
type SegKind = AgentSegment['kind'] | 'm'
interface Seg {
  from: number
  to: number
  kind: SegKind
}
const SEG_LABEL: Record<SegKind, string> = {
  w: 'работа',
  y: 'ожидание вас',
  a: 'ожидание других агентов',
  q: 'очередь прогонов',
  i: 'без дела',
  m: 'молчание',
}

/** С какого момента агент молчит: молчание — это отсутствие событий от сессии. */
const muteSince = (a: BoardAgent): string | null => a.lastSeen ?? a.lastSaid

function segmentsOf(a: BoardAgent): Seg[] {
  const end = a.ended ? Date.parse(a.ended) : nowMs.value
  const out = a.segments.map((s): Seg => ({ from: Date.parse(s.from), to: s.to ? Date.parse(s.to) : end, kind: s.kind }))
  // Молчащий числится работающим, и его последний отрезок приходит обычным.
  // Часть этого отрезка от последней вести до «сейчас» рисуем пустой рамкой, как в макете.
  const since = muteSince(a)
  if (a.state !== 'mute' || !since) return out
  const last = out.at(-1)
  // Весть пришла раньше, чем начался последний отрезок, — рамкой идёт он весь, соседние не трогаем.
  const cut = Math.max(Date.parse(since), last?.from ?? 0)
  if (cut >= end) return out
  if (last && last.to > cut) {
    out.pop()
    if (cut > last.from) out.push({ ...last, to: cut })
  }
  out.push({ from: cut, to: end, kind: 'm' })
  return out
}

const INHERIT_CLASS = { fork: 'ctx', brief: 'clean' } as const

const bars = computed(() =>
  lines.value.map(({ agent: a, y }) => {
    const first = a.segments[0]
    // Ветка отходит от родителя в момент запуска помощника; у постоянного агента — в начале его первого отрезка.
    const born = Date.parse(a.kind === 'sub' || !first ? a.born : first.from)
    const parentY = a.parent ? layout.value.pos.get(a.parent) : undefined
    const branch =
      parentY !== undefined && (born >= fromMs.value || range.value === 'day')
        ? { cls: a.inherit ? INHERIT_CLASS[a.inherit] : '', left: px(born), top: parentY + 15, height: y - parentY }
        : null
    // Вопросы владельцу стоят метками на линии агента: он их держит, но не стоит из-за них.
    const marks = heldAsks(a)
      .map((q) => ({ key: q.key, at: Date.parse(q.at) }))
      .filter((q) => q.at >= fromMs.value)
      .map((q) => {
        const short = decision(a.system, q.key)?.short ?? q.key
        return {
          key: q.key,
          to: decidePath(a.system, q.key),
          left: px(q.at),
          tip: `${clock(q.at)} · вопрос вам|${short}`,
          label: `Вопрос вам: ${short}`,
        }
      })
    const segs = segmentsOf(a)
      .filter((s) => s.to > fromMs.value)
      .map((s) => {
        const left = px(s.from)
        return {
          kind: s.kind,
          left,
          width: px(s.to) - left,
          tip: `${clock(s.from)}–${clock(s.to)}|${a.name}: ${SEG_LABEL[s.kind]}, ${dur((s.to - s.from) / 60_000)}`,
        }
      })
    return { id: a.id, top: y + 15, branch, marks, segs }
  }),
)

// ---------- подписи справа ----------
interface Status {
  /** Кого ждёт агент. Имя стоит отдельным элементом: длинное обрезается многоточием, а время остаётся видно. */
  waits: string | null
  text: string
  /** Сколько вопросов владельцу агент держит помимо своего ожидания. */
  asks: string | null
}

function status(a: BoardAgent): Status {
  const since = (iso: string): string => dur(minutesBetween(iso, nowIso.value))
  const n = heldAsks(a).length
  const asks = !n ? null : a.state === 'you' ? `ещё ${n}` : `${n} ${pl(n, 'вопрос', 'вопроса', 'вопросов')} вам`
  const plain = (text: string): Status => ({ waits: null, text, asks })
  if (a.state === 'end') return plain(a.ended ? `закончил в ${clock(Date.parse(a.ended))}` : AGENT_STATE.end)
  if (a.state === 'you' && a.wait) return plain(`ждёт вас ${since(a.wait.since)}`)
  if (a.state === 'wait' && a.wait) return { waits: name(a.wait.to), text: since(a.wait.since), asks }
  if (a.state === 'queue' && a.wait) return plain(`в очереди ${since(a.wait.since)}`)
  const silent = muteSince(a)
  if (a.state === 'mute' && silent) return plain(`молчит ${since(silent)}`)
  return plain(AGENT_STATE[a.state])
}

const notes = computed(() => lines.value.map((l) => ({ key: l.key, y: l.y, state: l.agent.state, ...status(l.agent) })))

// ---------- клавиатура: стрелки вверх и вниз ходят по списку и сразу выбирают агента ----------
const list = ref<HTMLElement | null>(null)
function onListKey(e: KeyboardEvent): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-nav]')
  if (!link || !list.value) return
  e.preventDefault()
  const links = [...list.value.querySelectorAll<HTMLAnchorElement>('a[data-nav]')]
  const next = links[links.indexOf(link) + (e.key === 'ArrowDown' ? 1 : -1)]
  const id = next?.dataset.id
  if (!next || !id) return
  next.focus()
  void navigateTo(`/agents/${encodeURIComponent(id)}`, { replace: true })
}
</script>

<template>
  <main id="main" class="sheet gr">
    <header class="fh">
      <h1 tabindex="-1">Кто кого завёл и чем занят</h1>
      <div class="seg" role="group" aria-label="Время">
        <button v-for="[value, label] in RANGES" :key="value" type="button" :aria-pressed="range === value" @click="range = value">
          {{ label }}
        </button>
      </div>
      <ul class="lg">
        <li><i class="sw g-w" />работает</li>
        <li><i class="sw g-y" />ждёт вас</li>
        <li><i class="sw g-a" />ждёт своих</li>
        <li><i class="sw g-q" />очередь</li>
        <li><i class="sw g-m" />молчит</li>
        <li><i class="qm" />вопрос вам</li>
        <li><i class="nd ctx" />с памятью родителя</li>
        <li><i class="nd clean" />с чистым брифом</li>
      </ul>
    </header>

    <div class="gw">
      <div class="gt" :style="{ '--h': `${layout.height}px` }">
        <div ref="list" class="gn" data-list @keydown="onListKey">
          <template v-for="item in layout.items" :key="item.key">
            <b v-if="item.kind === 'head'" class="gs" :style="{ top: `${item.y}px` }">{{ systemName(item.system) }}</b>
            <NuxtLink
              v-else
              :to="`/agents/${encodeURIComponent(item.agent.id)}`"
              data-nav
              :data-id="item.agent.id"
              :class="{ sub: item.agent.kind === 'sub' }"
              :style="{ top: `${item.y}px`, paddingLeft: `${8 + item.level * 14}px` }"
              aria-current-value="true"
              :aria-current="current?.id === item.agent.id ? 'true' : undefined"
            >
              <span>{{ item.agent.name }}</span>
            </NuxtLink>
          </template>
        </div>

        <div class="gc">
          <div v-if="range === 'day' && seenMs !== null && seenMs < nowMs" class="gone" :style="{ left: `${px(seenMs)}%` }"><span>без вас</span></div>
          <u v-for="t in ticks" :key="t.left" :style="{ left: `${t.left}%` }"><span>{{ t.label }}</span></u>
          <div v-if="currentY !== undefined" class="hl" :style="{ top: `${currentY}px` }" />
          <template v-for="h in heads" :key="h.key">
            <div v-if="h.y" class="ln" :style="{ top: `${h.y}px` }" />
          </template>
          <template v-for="bar in bars" :key="bar.id">
            <template v-if="bar.branch">
              <i
                class="con"
                :class="bar.branch.cls"
                :style="{ left: `${bar.branch.left}%`, top: `${bar.branch.top}px`, height: `${bar.branch.height}px` }"
              />
              <i class="node" :class="bar.branch.cls" :style="{ left: `${bar.branch.left}%`, top: `${bar.top}px` }" />
            </template>
            <NuxtLink
              v-for="q in bar.marks"
              :key="q.key"
              class="qm"
              :to="q.to"
              :style="{ left: `${q.left}%`, top: `${bar.top}px` }"
              :data-tip="q.tip"
              :aria-label="q.label"
            />
            <i
              v-for="(s, i) in bar.segs"
              :key="i"
              class="sg"
              :class="`g-${s.kind}`"
              :style="{ left: `${s.left}%`, width: `${s.width}%`, top: `${bar.top}px` }"
              :data-tip="s.tip"
            />
          </template>
        </div>

        <div class="gx">
          <!-- Внутри подписи нельзя ставить span: стили макета кладут каждый span в .gx отдельной строкой. -->
          <span v-for="n in notes" :key="n.key" :class="`c-${n.state}`" :style="{ top: `${n.y}px` }">
            <UiLamp :state="n.state" />
            <template v-if="n.waits !== null"><i class="wf" :title="n.waits">ждёт: {{ n.waits }}</i> {{ n.text }}</template>
            <template v-else>{{ n.text }}</template>
            <b v-if="n.asks" class="youl">{{ n.asks }}</b>
          </span>
        </div>
      </div>
    </div>
  </main>
</template>
