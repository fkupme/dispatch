<script setup lang="ts">
import { knotOf } from '~/components/queues/-wait'
import { pl } from '~/utils/format'

// Экран «Очереди и блокеры»: кто кого держит, очередь тяжёлых прогонов,
// принятое, но не выпущенное, и последние прогоны.
const { board, inSys, holders, agent, waitRings } = useBoard()

const waiting = computed(() => (board.value?.agents ?? []).filter((a) => inSys(a) && a.wait && a.state !== 'end'))
const anyAgents = computed(() => (board.value?.agents ?? []).some(inSys))

const summary = computed(() => {
  const n = waiting.value.length
  if (!n) return ''
  const d = holders.value.direct.length
  const mine = d ? `Ваши ответы отпустят ${d + holders.value.behind.length}.` : 'Из-за вас никто.'
  return `${n} ${pl(n, 'агент стоит', 'агента стоят', 'агентов стоят')}. ${mine}`
})

/** Круги ожидания: участники, начиная с того, кто ждёт дольше всех, и те, кто стоит следом за кругом. */
const knots = computed(() =>
  waitRings.value.map((ring) => {
    const since = (i: number): number => Date.parse(ring[i]?.wait?.since ?? '')
    const first = ring.reduce((best, _, i) => (since(i) < since(best) ? i : best), 0)
    const ids = new Set(ring.map((a) => a.id))
    return {
      ring: [...ring.slice(first), ...ring.slice(0, first)],
      tail: waiting.value.filter((a) => !ids.has(a.id) && knotOf(a, agent)?.some((x) => ids.has(x.id))),
    }
  }),
)
/** У этих цепочка где-то заканчивается: их показывает схема. Круг и стоящие за ним — в чёрном блоке над ней. */
const chained = computed(() => waiting.value.filter((a) => !knotOf(a, agent)))

// Пришли с другого экрана — фокус на заголовок, как в макете. При первом открытии страницы фокус не трогаем.
const heading = ref<HTMLElement | null>(null)
onMounted(() => {
  if (window.history.state?.back) heading.value?.focus()
})
</script>

<template>
  <div class="cols que">
    <main id="main" class="sheet">
      <header class="fh">
        <h1 ref="heading" tabindex="-1">Кто кого ждёт</h1>
        <p>{{ summary }}</p>
      </header>
      <QueuesKnot v-for="k in knots" :key="k.ring[0]?.id" :ring="k.ring" :tail="k.tail" />
      <QueuesWaitGraph v-if="chained.length" :waiting="chained" />
      <p v-else-if="!knots.length" class="nil">
        {{ anyAgents ? 'Никто никого не ждёт. Все заняты своим делом.' : 'Агентов ещё нет, ждать некому.' }}
      </p>
      <QueuesUnreleased />
    </main>
    <aside class="pane side wide">
      <QueuesHeavyQueue />
      <QueuesRecentRuns />
    </aside>
  </div>
</template>
