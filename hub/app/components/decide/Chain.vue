<script setup lang="ts">
import type { BoardDecision } from '#shared/board'
import { dur, minutesBetween } from '~/utils/format'
import { useDecide } from './-useDecide'

// Цепочка: какие задачи держит вопрос и какие поедут после ответа.
const props = defineProps<{ decision: BoardDecision }>()
const { agent, task, name } = useBoard()
const { now } = useDecide()

const answered = computed(() => props.decision.status === 'approved')
/** Ответ дошёл до команды, и отмену не просили: задачи уже едут. */
const moving = computed(() => answered.value && props.decision.handoff !== 'pending' && props.decision.cancel !== 'sent')
const mid = computed(() => answered.value && !moving.value)

const items = computed(() =>
  props.decision.frees.map((f) => {
    const t = task(props.decision.system, f.task)
    // Сколько стоит: с момента, когда исполнитель встал, а если он не ждёт — с последней перемены задачи.
    const since = (f.owner ? agent(f.owner)?.wait?.since : null) ?? t?.updatedAt ?? null
    return {
      key: f.task,
      title: t?.title ?? f.task,
      owner: f.owner ? name(f.owner) : '',
      stands: since ? dur(minutesBetween(since, now.value)) : null,
    }
  }),
)
</script>

<template>
  <section v-if="items.length" class="fr" :class="{ go: moving, mid }">
    <h3>{{ moving ? 'Поехали дальше' : mid ? 'Поедут, когда ответ дойдёт' : 'Держит' }}</h3>
    <ol>
      <li v-for="x in items" :key="x.key">
        <NuxtLink :to="`/tasks/${encodeURIComponent(x.key)}`">
          <b>{{ x.title }}</b>
          <small>{{ x.owner }}<template v-if="!answered && x.stands"> стоит {{ x.stands }}</template></small>
        </NuxtLink>
      </li>
      <li class="end">{{ answered ? 'Ответ дан' : 'Ваш ответ' }}</li>
    </ol>
  </section>
</template>
