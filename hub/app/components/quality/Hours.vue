<script setup lang="ts">
import type { QualityDay } from '#shared/quality'
import { dayLabel, num } from './-grade'

// Загрузка по часам: сколько агентов в среднем работало в каждый час выбранного дня.
const props = defineProps<{ day: QualityDay }>()

const TICKS = [0, 4, 8, 12, 16, 20]
const clock = (hour: number): string => `${hour}:00`

const known = computed(() => props.day.hours.flatMap((value, hour) => (value === null ? [] : [{ hour, value }])))
const peak = computed(() => known.value.reduce<{ hour: number; value: number } | null>((best, x) => (!best || x.value > best.value ? x : best), null))

const bars = computed(() =>
  Array.from({ length: 24 }, (_, hour) => {
    const value = props.day.hours[hour] ?? null
    const top = peak.value?.value ?? 0
    return {
      hour,
      value,
      height: value !== null && top > 0 ? (value / top) * 100 : 0,
      peak: top > 0 && peak.value?.hour === hour,
      tip: `${clock(hour)}–${clock(hour + 1)}|${value === null ? 'Событий команды в этот час нет' : `Работало в среднем: ${num(value)}`}`,
    }
  }),
)
/** То же самое словами для программы чтения с экрана. */
const spoken = computed(() => `Работало в среднем по часам. ${known.value.map((x) => `${clock(x.hour)}: ${num(x.value)}`).join('; ')}`)
</script>

<template>
  <section>
    <header class="sh">
      <h2>Загрузка по часам</h2>
      <p>{{ dayLabel(day.day) }}</p>
    </header>
    <template v-if="peak">
      <p class="gl">Сколько агентов работало в среднем. Больше всего в {{ clock(peak.hour) }} — {{ num(peak.value) }}.</p>
      <div class="qy-h" role="img" :aria-label="spoken">
        <span v-for="b in bars" :key="b.hour" :data-tip="b.tip">
          <i v-if="b.value !== null" :style="{ height: `${b.height}%` }" />
          <b v-if="b.peak && b.value !== null">{{ num(b.value) }}</b>
        </span>
      </div>
      <div class="qy-a" aria-hidden="true"><span v-for="h in TICKS" :key="h">{{ clock(h) }}</span></div>
    </template>
    <p v-else class="gl">По часам за этот день данных нет.</p>
  </section>
</template>
