<script setup lang="ts">
import type { BoardAgent, BoardThread } from '#shared/board'
import { AGENT_STATE, dur, minutesBetween } from '~/utils/format'

// Справка о ветке: что в ней ждёт владельца, к какой задаче она относится и кто в ней пишет.
const props = defineProps<{ thread: BoardThread }>()
const { board, agent, task } = useBoard()

const now = computed(() => board.value?.now ?? props.thread.lastAt)

/** Решения этой ветки, по которым владелец ещё не ответил. Временные тоже ждут его слова. */
const waiting = computed(() =>
  (board.value?.decisions ?? []).filter(
    (d) => d.system === props.thread.system && d.thread === props.thread.id && (d.status === 'open' || d.status === 'provisional'),
  ),
)
const about = computed(() => task(props.thread.system, props.thread.task))
const people = computed(() =>
  props.thread.participants.map((id) => (id === 'you' ? undefined : agent(id))).filter((a): a is BoardAgent => Boolean(a)),
)
</script>

<template>
  <section v-if="waiting.length">
    <h3>Ждёт вас в этой ветке</h3>
    <NuxtLink v-for="d in waiting" :key="d.key" class="mini" :class="{ you: d.kind !== 'temp' }" :to="`/decide/${encodeURIComponent(d.key)}`">
      <b>{{ d.short }}</b>
      <small>{{ d.kind === 'temp' ? 'решили без вас' : `ждёт ${dur(minutesBetween(d.at, now))}` }}</small>
    </NuxtLink>
  </section>
  <section v-if="about">
    <h3>Задача</h3>
    <NuxtLink class="mini" :to="`/tasks/${encodeURIComponent(about.key)}`"><b>{{ about.title }}</b><UiStatusTag :status="about.status" /></NuxtLink>
    <p class="gl">{{ about.goal }}</p>
  </section>
  <section>
    <h3>В ветке</h3>
    <NuxtLink v-for="a in people" :key="a.id" class="mini pp" :to="`/agents/${encodeURIComponent(a.id)}`">
      <UiFace :who="a.id" /><b>{{ a.name }}</b>
      <small><UiLamp :state="a.state" />{{ AGENT_STATE[a.state] }}</small>
    </NuxtLink>
  </section>
</template>
