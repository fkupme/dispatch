<script setup lang="ts">
import type { QualityDay } from '#shared/quality'
import { averageOf, dayLabel, num } from './-grade'

// Выбор дня: дата, средняя оценка и отметка у дня, который ещё идёт.
const props = defineProps<{ days: QualityDay[] }>()
const picked = defineModel<string>({ required: true })

const items = computed(() =>
  props.days.map((d) => {
    const average = averageOf(d)
    const label = dayLabel(d.day)
    const spoken = average === null ? 'оценки нет' : `средняя оценка ${num(average)} из 5`
    return { day: d.day, partial: d.partial, label, average, spoken: `${label}, ${spoken}${d.partial ? ', день ещё идёт' : ''}` }
  }),
)
</script>

<template>
  <div class="qy-d" role="group" aria-label="День">
    <button v-for="d in items" :key="d.day" type="button" :aria-pressed="d.day === picked" :aria-label="d.spoken" :title="d.spoken" @click="picked = d.day">
      <b>{{ d.label }}</b>
      <span>{{ d.average === null ? '—' : num(d.average) }}<em v-if="d.partial">идёт</em></span>
    </button>
  </div>
</template>
