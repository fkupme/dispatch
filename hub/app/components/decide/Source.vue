<script setup lang="ts">
import type { BoardDecision } from '#shared/board'

// «Откуда вопрос»: сообщения ветки, из которых вырос вопрос, от свежих к старым.
// Спор над ними — тот же блок, что в ленте: позиции и итог на двух экранах совпадают.
const props = defineProps<{ decision: BoardDecision }>()
const { thread } = useBoard()

const origin = computed(() => thread(props.decision.thread))
const messages = computed(() => {
  const d = props.decision
  const all = origin.value?.messages ?? []
  const i = d.message === null ? -1 : all.findIndex((m) => m.id === d.message)
  // Первоисточник известен: показываем его и то, о чём спорили до него, — предложения и возражения.
  // Не известен: всё, что ссылается на решение или его задачу.
  const list =
    i >= 0
      ? all.slice(0, i + 1).filter((m) => m.type === 'objection' || m.type === 'proposal' || m.id === d.message)
      : all.filter((m) => m.refs.includes(d.key) || (d.task !== null && m.refs.includes(d.task)))
  return [...list].reverse()
})
</script>

<template>
  <section v-if="origin" class="src">
    <header>
      <h3>Откуда вопрос</h3>
      <NuxtLink class="lk" :to="`/feed/${origin.id}`">Вся ветка, {{ origin.messages.length }}</NuxtLink>
    </header>
    <FeedDispute :thread="origin" />
    <UiMessageItem v-for="m in messages" :key="m.id" :message="m" :thread="origin" />
  </section>
</template>
