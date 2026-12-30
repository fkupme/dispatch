<script setup lang="ts">
import type { BoardAssumption } from '#shared/board'
import { TOUCH_DEPTH } from '~/utils/format'

// «Если это окажется не так»: разделы проекта, которые заденет допущение, и глубина переделки в каждом.
// Самая глубокая переделка стоит первой. Высота заливки у значка — та же глубина, что и подпись справа.
const props = defineProps<{ assumption: BoardAssumption }>()

const rows = computed(() =>
  props.assumption.touches.map((t) => ({ section: t.section, ...TOUCH_DEPTH[t.depth] })).sort((a, b) => b.level - a.level),
)
</script>

<template>
  <section class="hit3">
    <h3>Если это окажется не так</h3>
    <ul class="hz">
      <li v-for="t in rows" :key="t.section">
        <span class="dz" :class="`d${t.level}`" aria-hidden="true"><i /></span><b>{{ t.section }}</b><span>{{ t.long }}</span>
      </li>
    </ul>
  </section>
</template>
