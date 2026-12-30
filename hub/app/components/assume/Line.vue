<script setup lang="ts">
import type { BoardAssumption } from '#shared/board'
import { assumptionTo, byDepth } from './-assume'

// Допущение одной строкой со ссылкой в журнал: для карточек задачи и агента.
const props = defineProps<{ assumption: BoardAssumption }>()

const hits = computed(() => byDepth(props.assumption.touches))
const waitsOwner = computed(() => props.assumption.status === 'open' && props.assumption.level === 'approve')
const state = computed(() => {
  const a = props.assumption
  if (a.status === 'ok') return 'принято'
  if (a.status === 'redo') return 'на переделке'
  if (a.status === 'withdrawn') return 'отозвано'
  return a.level === 'approve' ? 'ждёт вас' : 'не разобрано'
})
</script>

<template>
  <NuxtLink class="mini al" :to="assumptionTo(assumption)">
    <b>{{ assumption.text }}</b>
    <small>
      <span v-for="t in hits" :key="t.section" class="uz"><AssumeDepth :depth="t.depth" />{{ t.section }}</span><span :class="{ youl: waitsOwner }">{{ state }}</span>
    </small>
  </NuxtLink>
</template>
