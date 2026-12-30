<script setup lang="ts">
import { disputeOutcome } from '~/components/feed/Dispute.vue'

// Правая колонка всей ленты: список споров и памятка, как читать сообщения.
const { board, inSys } = useBoard()

const disputes = computed(() => {
  const b = board.value
  if (!b) return []
  return b.threads
    .filter((t) => t.dispute && inSys(t))
    .map((t) => ({ id: t.id, title: t.title, outcome: disputeOutcome(t, b.now, b.decisions) }))
})
</script>

<template>
  <section>
    <h3>Споры</h3>
    <NuxtLink v-for="t in disputes" :key="t.id" class="mini" :to="`/feed/${t.id}`"><b>{{ t.title }}</b><small>{{ t.outcome }}</small></NuxtLink>
    <p v-if="!disputes.length" class="gl">Споров нет.</p>
  </section>
  <section>
    <h3>Как читать</h3>
    <p class="gl">Кто, кому, когда и о чём — из данных. Крупная фраза — выжимка лёгкой модели, она может ошибаться. Оригинал всегда рядом. Чтобы написать агенту, откройте ветку.</p>
  </section>
</template>
