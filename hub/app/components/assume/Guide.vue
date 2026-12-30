<script setup lang="ts">
import type { BoardAssumption } from '#shared/board'
import { pl } from '~/utils/format'
import { useAssumeScreen } from './-assume'

// Правая колонка, пока ничего не выбрано: как устроен журнал и где допущений больше всего.
const props = defineProps<{
  /** Неразобранные допущения, которые сейчас в журнале. */
  open: BoardAssumption[]
}>()
const { toggleFilter } = useAssumeScreen()

/** Четыре раздела, которые заденет больше всего неразобранных допущений. */
const top = computed(() => {
  const counts = new Map<string, { system: string; section: string; count: number }>()
  for (const a of props.open) {
    for (const section of new Set(a.touches.map((t) => t.section))) {
      const key = `${a.system}|${section}`
      const row = counts.get(key) ?? { system: a.system, section, count: 0 }
      row.count++
      counts.set(key, row)
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 4)
})
</script>

<template>
  <section>
    <h3>Как это работает</h3>
    <p class="gl">Агент записывает каждое решение, которое принял сам, и называет разделы, которые придётся трогать, если он ошибся.</p>
    <p class="gl">Только дополнить — запись в журнал. Править — ещё и сообщение вам. Переписать или править три раздела — агент не начинает без вашего «да».</p>
  </section>
  <section>
    <h3>Где копится больше всего</h3>
    <button v-for="t in top" :key="`${t.system}|${t.section}`" class="mini" type="button" @click="toggleFilter(t.system, t.section)">
      <b>{{ t.section }}</b>
      <small><UiSysTag :system="t.system" /> {{ t.count }} {{ pl(t.count, 'допущение', 'допущения', 'допущений') }}</small>
    </button>
    <p v-if="!top.length" class="gl">Пока нигде.</p>
  </section>
</template>
