<script setup lang="ts">
import type { AgentState } from '#shared/board'
import { dayMonth, dur, hm, minutesBetween, pl, when } from '~/utils/format'
import { EVENT_ICON, EVENT_NAME, useDecide } from './-useDecide'

// Полоса обстановки: по строке на систему — кто в каком состоянии и что случилось, пока владельца не было.
const emit = defineEmits<{ miss: [] }>()
const { board, sys, setSystem, name } = useBoard()
const { now, since, eventPath } = useDecide()

const events = computed(() => board.value?.events ?? [])
/** Непросмотренных событий нет — владелец в курсе. */
const seen = computed(() => events.value.length === 0)
const title = computed(() => (seen.value ? `Вы в курсе на ${hm(now.value)}` : `Вас не было ${dur(minutesBetween(since.value, now.value))}`))

const from = computed(() => Date.parse(since.value))
const span = computed(() => Math.max(1, Date.parse(now.value) - from.value))
const share = (iso: string): number => Math.min(1, Math.max(0, (Date.parse(iso) - from.value) / span.value))

/** Отметки времени на шкале: целые часы, а на длинном отрезке реже, чтобы подписи не слипались. */
const hours = computed(() => {
  const to = from.value + span.value
  const total = span.value / 3_600_000
  const step = [1, 2, 3, 6, 12, 24].find((s) => total / s <= 8) ?? Math.ceil(total / 8 / 24) * 24
  const t = new Date(from.value)
  t.setMinutes(0, 0, 0)
  t.setHours(t.getHours() + 1)
  while (t.getHours() % Math.min(step, 24)) t.setHours(t.getHours() + 1)
  const out: Array<{ at: number; left: string; label: string }> = []
  for (; t.getTime() <= to; t.setHours(t.getHours() + step)) {
    out.push({
      at: t.getTime(),
      left: `${((t.getTime() - from.value) / span.value) * 100}%`,
      label: total > 24 && t.getHours() === 0 ? dayMonth(t.toISOString()) : `${t.getHours()}:00`,
    })
  }
  return out
})

// Закончивших в строке нет: полоса показывает, кто на линии сейчас.
type Shown = Exclude<AgentState, 'end'>
const ORDER: Shown[] = ['you', 'work', 'wait', 'queue', 'mute', 'idle']
const WORD: Record<Shown, (n: number) => string> = {
  you: (n) => `${pl(n, 'ждёт', 'ждут', 'ждут')} вас`,
  work: (n) => pl(n, 'работает', 'работают', 'работают'),
  wait: (n) => `${pl(n, 'ждёт', 'ждут', 'ждут')} своих`,
  queue: () => 'в очереди',
  mute: (n) => pl(n, 'молчит', 'молчат', 'молчат'),
  idle: (n) => pl(n, 'свободен', 'свободны', 'свободны'),
}

const rows = computed(() =>
  (board.value?.systems ?? []).map((s) => {
    // Временные помощники в счёт не идут: считаем постоянных агентов системы.
    const count = new Map<AgentState, number>()
    for (const a of board.value?.agents ?? []) {
      if (a.system === s.id && a.kind !== 'sub') count.set(a.state, (count.get(a.state) ?? 0) + 1)
    }
    return {
      system: s,
      counts: ORDER.flatMap((state) => {
        const n = count.get(state)
        return n ? [{ state, n, word: WORD[state](n) }] : []
      }),
      events: events.value.filter((e) => e.system === s.id).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    }
  }),
)

// Метки событий не наезжают друг на друга: сдвигаем соседей, как в макете.
const root = ref<HTMLElement | null>(null)
function place(): void {
  for (const track of root.value?.querySelectorAll<HTMLElement>('[data-trk]') ?? []) {
    const width = track.clientWidth - 22
    const marks = [...track.querySelectorAll<HTMLElement>('.ev')]
    let last = -99
    const xs = marks.map((e) => {
      const x = Math.max(Number(e.dataset.p) * width, last + 23)
      last = x
      return x
    })
    let limit = width
    for (let i = xs.length - 1; i >= 0; i--) {
      xs[i] = Math.min(xs[i]!, limit)
      limit = xs[i]! - 23
    }
    marks.forEach((e, i) => (e.style.left = `${xs[i]}px`))
  }
}

let frame = 0
function onResize(): void {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(place)
}
onMounted(() => {
  place()
  addEventListener('resize', onResize)
  void document.fonts?.ready.then(place)
})
onUpdated(place)
onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  removeEventListener('resize', onResize)
})
</script>

<template>
  <section ref="root" class="strip" aria-label="Обстановка по системам">
    <header>
      <h2>{{ title }}</h2>
      <button class="bt" type="button" data-k="miss" @click="emit('miss')">
        Что я пропустил?<span v-if="!seen" class="n">{{ events.length }}</span>
      </button>
      <div class="hrs" aria-hidden="true">
        <span v-for="h in hours" :key="h.at" :style="{ left: h.left }">{{ h.label }}</span>
      </div>
    </header>

    <div v-for="r in rows" :key="r.system.id" class="sr" :class="{ dim: sys !== 'all' && sys !== r.system.id }">
      <button class="srn" type="button" :data-k="`sr-${r.system.id}`" @click="setSystem(sys === r.system.id ? 'all' : r.system.id)">
        <b>{{ r.system.name }}</b><small v-if="r.system.orchestrator">{{ name(r.system.orchestrator) }}</small>
      </button>
      <div class="srs">
        <span v-for="c in r.counts" :key="c.state" class="cn" :class="`c-${c.state}`"><UiLamp :state="c.state" /><b>{{ c.n }}</b> <span class="wd">{{ c.word }}</span></span>
      </div>
      <div class="trk" data-trk>
        <u v-for="h in hours" :key="h.at" :style="{ left: h.left }" />
        <NuxtLink
          v-for="e in r.events"
          :key="e.id"
          class="ev"
          :class="`e-${e.kind}`"
          :to="eventPath(e)"
          :data-p="share(e.at)"
          :data-tip="`${when(e.at, now)} · ${EVENT_NAME[e.kind]}|${e.text}`"
          :aria-label="`${when(e.at, now)}, ${EVENT_NAME[e.kind]}: ${e.text}`"
        >
          <UiIc :name="EVENT_ICON[e.kind]" />
        </NuxtLink>
      </div>
    </div>
  </section>
</template>
