<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import type { BoardDecision } from '#shared/board'
import { uid } from './-useDecide'

// Строка очереди решений. Подпись под названием и кнопку справа задаёт раздел очереди.
const props = defineProps<{
  decision: BoardDecision
  variant: 'ask' | 'yes' | 'temp' | 'back' | 'done'
  to: RouteLocationRaw
  /** Эта карточка сейчас открыта. */
  open: boolean
}>()

const id = computed(() => uid(props.decision))
</script>

<template>
  <div class="qi" :class="variant" :data-flip="id">
    <NuxtLink :to="to" data-nav :data-k="`q-${id}`" :aria-current="open ? 'true' : undefined">
      <b><slot name="icon" />{{ decision.short }}</b>
      <small><UiSysTag :system="decision.system" /><slot /></small>
    </NuxtLink>
    <slot name="action" />
  </div>
</template>
