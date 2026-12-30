<script setup lang="ts">
import type { BoardAgent } from '#shared/board'
import { dur, minutesBetween, when } from '~/utils/format'

// Справка временного помощника: тип, поручение, время работы, итог, родитель, задача, скиллы.
// Ниже стоит карточка родителя. Повторяет subNote из принятого макета (docs/design/mockup.js).
const props = defineProps<{ agent: BoardAgent }>()

const { board, agent: findAgent, task: findTask, name } = useBoard()

const a = computed(() => props.agent)
const now = computed(() => board.value?.now ?? new Date().toISOString())
const parent = computed(() => findAgent(a.value.parent))
const task = computed(() => findTask(a.value.system, a.value.task))

/** Ставит точку в конце фразы, если автор её не поставил. */
const sentence = (text: string): string => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`)

const worked = computed(() => {
  const from = when(a.value.born, now.value)
  return a.value.ended
    ? `${from}–${when(a.value.ended, now.value)}, ${dur(minutesBetween(a.value.born, a.value.ended))}`
    : `с ${from}, уже ${dur(minutesBetween(a.value.born, now.value))}`
})
const inherit = computed(() => (a.value.inherit === 'fork' ? ', с памятью' : a.value.inherit === 'brief' ? ', с чистым брифом' : ''))
</script>

<template>
  <section class="sn">
    <p class="dm"><span>временный помощник</span><code v-if="a.subType">{{ a.subType }}</code></p>
    <h2>{{ a.name }}</h2>
    <p v-if="a.doing" class="snb">{{ sentence(a.doing) }}</p>
    <dl class="facts">
      <div>
        <dt>{{ a.ended ? 'Работал' : 'Работает' }}</dt>
        <dd>{{ worked }}</dd>
      </div>
      <div v-if="a.ended && a.outcome">
        <dt>Итог</dt>
        <dd>{{ a.outcome }}</dd>
      </div>
      <div v-if="a.parent">
        <dt>Родитель</dt>
        <dd><NuxtLink class="lk" :to="`/agents/${encodeURIComponent(a.parent)}`">{{ name(a.parent) }}</NuxtLink>{{ inherit }}</dd>
      </div>
      <div v-if="a.task">
        <dt>Для задачи</dt>
        <dd><NuxtLink class="lk" :to="`/tasks/${encodeURIComponent(a.task)}`">{{ task?.title ?? a.task }}</NuxtLink></dd>
      </div>
      <div>
        <dt>Скиллы</dt>
        <dd>{{ a.skills.join(', ') || 'не загружал' }}</dd>
      </div>
    </dl>
  </section>
  <AgentsCard v-if="parent" :agent="parent" as-parent />
</template>
