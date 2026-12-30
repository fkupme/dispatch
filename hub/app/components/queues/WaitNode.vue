<script setup lang="ts">
import type { BoardAgent } from '#shared/board'
import { dur, minutesBetween } from '~/utils/format'

// Агент, который кого-то ждёт: имя, сколько стоит и чего ждёт.
// Оранжевым выделен только тот, кто ждёт владельца напрямую.
const props = defineProps<{
  agent: BoardAgent
  /** Ступень лесенки: дальнее звено стоит под тем, кого ждёт, и сдвинуто вправо. Глубже четырёх ступеней не сдвигаем. */
  level?: number
}>()
const { board } = useBoard()

const wait = computed(() => props.agent.wait)
const stands = computed(() => (wait.value ? dur(minutesBetween(wait.value.since, board.value?.now ?? wait.value.since)) : ''))
</script>

<template>
  <NuxtLink
    v-if="wait"
    class="wn"
    :class="{ you: wait.to === 'you' }"
    :to="`/agents/${encodeURIComponent(agent.id)}`"
    :data-n="agent.id"
    :data-to="wait.to"
    :style="level ? { marginLeft: `${Math.min(level, 4) * 20}px` } : undefined"
  >
    <b>{{ agent.name }}</b><em>{{ stands }}</em>
    <small><UiSysTag :system="agent.system" /><span>{{ wait.why }}</span></small>
  </NuxtLink>
</template>
