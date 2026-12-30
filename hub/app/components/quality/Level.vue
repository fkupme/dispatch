<script setup lang="ts">
import type { QLevel } from '#shared/quality'
import { LEVEL } from './-grade'

// Отметка уровня: галочка, половина круга или крестик. Форма разная, чтобы читалось без цвета.
const props = defineProps<{ level: QLevel }>()
const view = computed(() => LEVEL[props.level])
</script>

<template>
  <span class="qy-l" :class="`q-${level}`" role="img" :aria-label="view.label"><UiIc v-if="view.icon" :name="view.icon" /></span>
</template>
