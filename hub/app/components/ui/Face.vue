<script setup lang="ts">
import type { AgentRef } from '#shared/board'

// Кружок с двумя буквами: агент, владелец («Вы») или сам хаб.
const props = defineProps<{ who: AgentRef | 'you' | null }>()
const { agent } = useBoard()

const found = computed(() => (props.who && props.who !== 'you' ? agent(props.who) : undefined))
const kindClass = computed(() => (found.value?.kind === 'orchestrator' ? 'orch' : found.value?.kind === 'sub' ? 'sub' : ''))
</script>

<template>
  <span v-if="who === 'you'" class="face me">Вы</span>
  <span v-else class="face" :class="kindClass">{{ found?.initials ?? 'Хб' }}</span>
</template>
