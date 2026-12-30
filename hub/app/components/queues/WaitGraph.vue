<script setup lang="ts">
import type { AgentRef, BoardAgent, WaitTarget } from '#shared/board'
import { AGENT_STATE, pl } from '~/utils/format'

// Схема «кто кого ждёт» в три колонки: справа концы цепочек (владелец, очередь прогонов или занятый агент),
// посередине те, кто ждёт их напрямую, слева те, кто стоит следом. Столбцов всегда три:
// звенья длинной цепочки идут в левой колонке лесенкой, каждое под тем, кого ждёт.
const props = defineProps<{
  /** Все, чья цепочка ожидания где-то заканчивается. Круги сюда не попадают, они показаны блоком над схемой. */
  waiting: BoardAgent[]
}>()
const { board, sys, agent, name, rootOf, holders } = useBoard()

interface Waiter {
  agent: BoardAgent
  wait: NonNullable<BoardAgent['wait']>
}

const layout = computed(() => {
  const all: Waiter[] = props.waiting.flatMap((a) => (a.wait ? [{ agent: a, wait: a.wait }] : []))
  const byId = new Map(all.map((w) => [w.agent.id, w]))
  // Конец цепочки — тот, кто сам никого не ждёт: владелец, очередь или работающий агент.
  const isEnd = (to: WaitTarget): boolean => to === 'you' || to === 'queue' || !byId.has(to)

  const direct = all.filter((w) => isEnd(w.wait.to))
  // Владелец всегда первый: его ответы отпускают больше всего.
  const ends = [...new Set(direct.map((w) => w.wait.to))].sort((a, b) => Number(a !== 'you') - Number(b !== 'you'))
  const mid = ends.flatMap((e) =>
    direct.filter((w) => w.wait.to === e).sort((a, b) => Date.parse(a.wait.since) - Date.parse(b.wait.since)),
  )

  // Кто ждёт узел средней колонки, стоит слева от него. Кто ждёт уже их — сразу под ними, ступенью глубже.
  // Обход идёт против ожидания от узлов с концом, поэтому в круг попасть не может.
  const under = (id: AgentRef, level: number): Array<Waiter & { level: number }> =>
    all.filter((w) => w.wait.to === id).flatMap((w) => [{ ...w, level }, ...under(w.agent.id, level + 1)])
  const far = mid.flatMap((m) => under(m.agent.id, 0))

  return { ends, mid, far }
})

const freed = computed(() => {
  const d = holders.value.direct.length
  return `${d} ${pl(d, 'ответ отпустит', 'ответа отпустят', 'ответов отпустят')} ${d + holders.value.behind.length}`
})
const runningLabel = computed(() => board.value?.queue.find((x) => x.state === 'running')?.label ?? null)

function endNote(id: AgentRef): string {
  const a = agent(id)
  return a ? `${AGENT_STATE[a.state]}, вопрос ещё не разобран` : 'вопрос ещё не разобран'
}

// ---------- линии связей ----------
// Положение узлов задаёт вёрстка, поэтому линии считаем по готовой разметке, как в макете.
interface Wire {
  id: string
  d: string
  x: number
  y: number
  /** Цепочка заканчивается на владельце. */
  you: boolean
  /** Ждёт владельца напрямую: линия сплошная. */
  direct: boolean
}

const graph = ref<HTMLElement | null>(null)
const viewBox = ref<string | undefined>(undefined)
const wires = ref<Wire[]>([])

function draw(): void {
  const g = graph.value
  if (!g) return
  const b = g.getBoundingClientRect()
  const box = (e: Element) => {
    const r = e.getBoundingClientRect()
    return { l: r.left - b.left, r: r.right - b.left, b: r.bottom - b.top, m: r.top - b.top + r.height / 2, h: r.height }
  }

  const targets = new Map<string, HTMLElement>()
  for (const e of g.querySelectorAll<HTMLElement>('[data-n]')) if (e.dataset.n) targets.set(e.dataset.n, e)
  const groups = new Map<string, HTMLElement[]>()
  for (const n of g.querySelectorAll<HTMLElement>('[data-to]')) {
    const to = n.dataset.to ?? ''
    groups.set(to, [...(groups.get(to) ?? []), n])
  }

  const out: Wire[] = []
  for (const [to, nodes] of groups) {
    const end = targets.get(to)
    if (!end) continue
    const E = box(end)
    nodes.forEach((node, i) => {
      const N = box(node)
      const id = node.dataset.n ?? ''
      const a = agent(id)
      const you = a ? rootOf(a) === 'you' : false
      // Ступень лесенки: тот, кого ждут, стоит выше в той же колонке. Линия — короткий уголок от его нижнего края.
      if (node.parentElement === end.parentElement) {
        out.push({ id, d: `M${N.l} ${N.m}H${E.l + 16}l-6 -6V${E.b}`, x: N.l, y: N.m, you, direct: false })
        return
      }
      // Несколько линий в один узел расходятся по его высоте, чтобы не слиться в одну.
      const shift = i - (nodes.length - 1) / 2
      const ty = E.m + shift * Math.min(12, E.h / (nodes.length + 1))
      const dy = ty - N.m
      const gap = E.l - N.r
      const slant = Math.min(Math.abs(dy), gap - 16)
      const s = Math.sign(dy)
      let d: string
      if (Math.abs(dy) < 2) {
        d = `M${N.r} ${N.m}H${E.l}`
      } else if (Math.abs(dy) <= gap - 16) {
        d = `M${N.r} ${N.m}H${N.r + (gap - slant) / 2}l${slant} ${dy}H${E.l}`
      } else {
        // Перепад больше зазора между колонками: идём ступенькой, у каждой линии свой стояк.
        // Стояки к владельцу сдвинуты влево от середины зазора, остальные вправо, чтобы не шли друг по другу.
        const k = Math.min(8, gap / 4)
        const f = Math.min(9, gap * 0.14)
        const cx = Math.max(N.r + k + 1, Math.min(E.l - k - 1, N.r + gap / 2 + (to === 'you' ? -f : f * 1.5) - s * shift * 9))
        d = `M${N.r} ${N.m}H${cx - k}l${k} ${s * k}V${ty - s * k}l${k} ${s * k}H${E.l}`
      }
      out.push({ id, d, x: N.r, y: N.m, you, direct: to === 'you' })
    })
  }
  viewBox.value = `0 0 ${b.width} ${b.height}`
  wires.value = out
}

let frame = 0
function redraw(): void {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(draw)
}

// Наблюдатель срабатывает и при изменении окна, и когда узлы меняют высоту после загрузки шрифта.
let observer: ResizeObserver | null = null
onMounted(() => {
  draw()
  if (graph.value) {
    observer = new ResizeObserver(redraw)
    observer.observe(graph.value)
  }
  void document.fonts?.ready.then(draw)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(frame)
})
// Новая доска или другая система меняют состав и высоту узлов: линии считаем после перерисовки.
watch([board, sys], draw, { flush: 'post' })
</script>

<template>
  <div ref="graph" class="wg">
    <svg aria-hidden="true" :viewBox="viewBox">
      <template v-for="w in wires" :key="w.id">
        <path :class="{ you: w.you, dir: w.direct }" :d="w.d" />
        <circle :class="{ you: w.you }" :cx="w.x" :cy="w.y" r="3.500" />
      </template>
    </svg>
    <div class="wc">
      <QueuesWaitNode v-for="w in layout.far" :key="w.agent.id" :agent="w.agent" :level="w.level" />
    </div>
    <div class="wc">
      <QueuesWaitNode v-for="w in layout.mid" :key="w.agent.id" :agent="w.agent" />
    </div>
    <div class="wc">
      <template v-for="e in layout.ends" :key="e">
        <NuxtLink v-if="e === 'you'" class="wn end you" to="/decide" data-n="you">
          <b>Вы</b><small>{{ freed }}</small>
        </NuxtLink>
        <div v-else-if="e === 'queue'" class="wn end" data-n="queue">
          <b>Очередь прогонов</b><small v-if="runningLabel">идёт: {{ runningLabel }}</small>
        </div>
        <NuxtLink v-else class="wn end" :to="`/agents/${encodeURIComponent(e)}`" :data-n="e">
          <b>{{ name(e) }}</b><small>{{ endNote(e) }}</small>
        </NuxtLink>
      </template>
    </div>
  </div>
</template>
