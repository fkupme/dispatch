<script setup lang="ts">
import type { TouchDepth } from '#shared/board'
import { TOUCH_DEPTH } from '~/utils/format'

// Значок глубины: высота заливки показывает, сколько придётся переделать в разделе.
// С названием раздела значок читается вслух («Залы: править»), без него он только украшает подпись рядом.
defineProps<{ depth: TouchDepth; section?: string }>()
</script>

<template>
  <span
    class="dz"
    :class="`d${TOUCH_DEPTH[depth].level}`"
    :role="section ? 'img' : undefined"
    :aria-label="section ? `${section}: ${TOUCH_DEPTH[depth].short}` : undefined"
    :aria-hidden="section ? undefined : 'true'"
  ><i /></span>
</template>
