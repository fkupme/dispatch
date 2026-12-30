<script setup lang="ts">
import type { BoardAssumption, BoardSystem } from '#shared/board'
import { ASSUMPTION_LEVEL } from '~/utils/format'
import { LEVELS, depthOf, reviewable, useAssumeScreen } from './-assume'

// Таблица одной системы: строки — допущения по ступеням, столбцы — разделы проекта, которые они заденут.
const props = defineProps<{
  system: BoardSystem
  /** Допущения этой системы, уже отобранные по агенту. */
  rows: BoardAssumption[]
}>()
const { filter, toggleFilter, isChecked, toggleMany, oldOpen } = useAssumeScreen()

/** Больше столбцов таблица не показывает: дальше разделы не помещаются в строку. */
const MAX_COLS = 8

const newestFirst = (a: BoardAssumption, b: BoardAssumption): number => Date.parse(b.at) - Date.parse(a.at)
const live = computed(() => props.rows.filter((a) => a.status === 'open'))
const old = computed(() => props.rows.filter((a) => a.status !== 'open').sort(newestFirst))

/** Раздел, по которому отобрана эта таблица. */
const picked = computed(() => (filter.value?.system === props.system.id ? filter.value.section : null))

/** Сколько неразобранных допущений заденут раздел. */
const count = (section: string): number => live.value.filter((a) => depthOf(a, section)).length

/** Только затронутые разделы, самые частые первыми; при равном счёте — в порядке устава. */
const cols = computed(() => {
  const order = (section: string): number => {
    const i = props.system.sections.indexOf(section)
    return i < 0 ? Number.MAX_SAFE_INTEGER : i
  }
  const all = [...new Set(props.rows.flatMap((a) => a.touches.map((t) => t.section)))].sort(
    (a, b) => count(b) - count(a) || order(a) - order(b),
  )
  const shown = all.slice(0, MAX_COLS)
  // Отбор включили из подсказки по разделу, который не поместился: без столбца его было бы нечем снять.
  if (picked.value && all.includes(picked.value) && !shown.includes(picked.value)) shown[shown.length - 1] = picked.value
  return shown
})

const groups = computed(() => {
  const section = picked.value
  const visible = live.value.filter((a) => !section || depthOf(a, section)).sort(newestFirst)
  return LEVELS.map((level) => {
    const rows = visible.filter((a) => a.level === level)
    const ids = rows.filter(reviewable).map((a) => a.id)
    return { level, rows, ids, on: ids.filter(isChecked).length }
  }).filter((g) => g.rows.length)
})

/** Отозванное лежит в том же свёрнутом списке: разбирать его не нужно. */
const oldLabel = computed(() => (old.value.some((a) => a.status === 'withdrawn') ? 'Разобрано и отозвано' : 'Разобрано'))
const expanded = computed(() => Boolean(oldOpen.value[props.system.id]))
function toggleOld(): void {
  oldOpen.value = { ...oldOpen.value, [props.system.id]: !expanded.value }
}
</script>

<template>
  <!-- repeat(0, …) в сетке строки недопустим, поэтому столбцов считаем не меньше одного. -->
  <section class="am" :style="{ '--c': Math.max(cols.length, 1) }" :aria-label="system.name">
    <div class="ar hd">
      <span />
      <h2>{{ system.name }}</h2>
      <button
        v-for="c in cols"
        :key="c"
        type="button"
        :aria-pressed="picked === c"
        :title="picked === c ? 'Показать все разделы' : `Только «${c}»`"
        @click="toggleFilter(system.id, c)"
      >
        <span>{{ c }}</span><b>{{ count(c) }}</b>
      </button>
    </div>

    <template v-for="g in groups" :key="g.level">
      <div class="ar gh3">
        <label v-if="g.ids.length" class="ck">
          <input
            type="checkbox"
            :checked="g.on === g.ids.length"
            :indeterminate="g.on > 0 && g.on < g.ids.length"
            :aria-label="`Отметить все: ${ASSUMPTION_LEVEL[g.level]}`"
            @change="toggleMany(g.ids)"
          />
        </label>
        <span v-else />
        <h3>{{ ASSUMPTION_LEVEL[g.level] }}<span>{{ g.rows.length }}</span></h3>
        <span v-for="c in cols" :key="c" class="az" />
      </div>
      <AssumeRow v-for="a in g.rows" :key="a.id" :assumption="a" :cols="cols" />
    </template>
    <p v-if="!groups.length" class="nil">Всё разобрано.</p>

    <template v-if="old.length && !picked">
      <div class="ar gh3 od">
        <span />
        <button class="lk" type="button" :aria-expanded="expanded" @click="toggleOld">
          {{ expanded ? 'Свернуть разобранные' : `${oldLabel} за неделю, ${old.length}` }}
        </button>
      </div>
      <template v-if="expanded">
        <AssumeRow v-for="a in old" :key="a.id" :assumption="a" :cols="cols" />
      </template>
    </template>
  </section>
</template>
