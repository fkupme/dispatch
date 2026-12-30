<script setup lang="ts">
import type { AgentState } from '#shared/board'

// Лампочка состояния. Оранжевая значит только одно: ждут владельца.
defineProps<{ state: AgentState }>()
</script>

<template>
  <i class="lamp" :class="`l-${state}`" aria-hidden="true" />
</template>
