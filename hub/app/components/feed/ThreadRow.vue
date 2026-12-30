<script setup lang="ts">
import type { BoardThread } from '#shared/board'
import { messageGist } from '~/components/ui/MessageItem.vue'
import { pl, when } from '~/utils/format'

// Строка ветки в списке слева: название, последнее сообщение и метки.
const props = defineProps<{ thread: BoardThread; current: boolean }>()
const { board, name } = useBoard()

const path = computed(() => `/feed/${props.thread.id}`)
const last = computed(() => props.thread.messages.at(-1))
const lastAt = computed(() => last.value?.at ?? props.thread.lastAt)
const now = computed(() => board.value?.now ?? props.thread.lastAt)

/** Сколько сообщений пришло после отметки «последний просмотр». Без отметки считать не от чего. */
const fresh = computed(() => {
  const seen = board.value?.seenAt
  if (!seen) return null
  const from = Date.parse(seen)
  return props.thread.messages.filter((m) => Date.parse(m.at) >= from).length
})
</script>

<template>
  <NuxtLink class="ti" :to="path" :data-nav="path" :aria-current="current ? 'true' : undefined">
    <span class="tt"><b>{{ thread.title }}</b><time :datetime="lastAt">{{ when(lastAt, now) }}</time></span>
    <span v-if="last" class="tl"><i>{{ last.from === 'you' ? 'Вы' : name(last.from) }}:</i> {{ messageGist(last) }}</span>
    <small>
      <UiSysTag :system="thread.system" />
      <span v-if="thread.task">{{ thread.task }}</span>
      <span v-if="thread.dispute" class="dt" :class="{ over: thread.dispute.ended !== null }"><UiIc name="no" />{{ thread.dispute.ended !== null ? 'спор окончен' : 'спор' }}</span>
      <span v-if="last?.type === 'blocker'" class="dt sp"><UiIc name="stop" />мешает</span>
      <span v-if="fresh !== null">{{ fresh ? `${fresh} ${pl(fresh, 'новое', 'новых', 'новых')}` : 'нового нет' }}</span>
    </small>
  </NuxtLink>
</template>
