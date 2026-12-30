<script setup lang="ts">
import type { BoardDecision } from '#shared/board'
import { uid, useDecide } from './-useDecide'

// Кнопки под карточкой. Главную кнопку даёт карточка, здесь возврат на уточнение и первоисточник.
// У карточки допущения возврат — это ответ «не так»: владелец пишет, как правильно, и агент сразу делает по его словам.
const props = defineProps<{ decision: BoardDecision }>()
const { offline, thread, name } = useBoard()
const { backFor, busy, sendBack, source } = useDecide()

const id = computed(() => uid(props.decision))
const open = computed(() => backFor.value === id.value)
const locked = computed(() => offline.value || busy.value)
const assumes = computed(() => props.decision.assumption !== null)
const note = ref('')
const area = ref<HTMLTextAreaElement | null>(null)
const backButton = ref<HTMLButtonElement | null>(null)

async function toggle(): Promise<void> {
  const opening = !open.value
  backFor.value = opening ? id.value : null
  await nextTick()
  ;(opening ? area.value : backButton.value)?.focus()
}

function submit(): void {
  const text = note.value.trim()
  if (!text) {
    area.value?.focus()
    return
  }
  void sendBack(props.decision, text)
}
</script>

<template>
  <div class="act">
    <slot />
    <button
      v-if="decision.status !== 'returned'"
      ref="backButton"
      class="bt big"
      type="button"
      data-k="bk"
      :aria-expanded="open"
      :disabled="locked"
      @click="toggle"
    >
      {{ assumes ? 'Не так, объяснить' : 'Вернуть на уточнение' }}
    </button>
    <button class="bt big gh" type="button" data-k="so" :disabled="!thread(decision.thread)" @click="source(decision)">Открыть первоисточник</button>
  </div>
  <form v-if="open" class="rt" @submit.prevent="submit">
    <label class="fld">
      <span>{{ assumes ? 'Как правильно' : 'Что уточнить' }}</span>
      <textarea
        ref="area"
        v-model="note"
        rows="2"
        data-k="rt"
        required
        :placeholder="assumes ? 'Например: два хозяина, оба могут править' : 'Например: сколько таких случаев в неделю?'"
      />
    </label>
    <div>
      <button class="bt you" type="submit" :disabled="locked">Отправить команде</button>
      <button type="button" class="bt gh" data-k="bkx" @click="toggle">Не возвращать</button>
      <small>{{ assumes ? `${name(decision.from)} начнёт сразу по вашему ответу.` : 'Задача перестанет числиться за вами, пока не ответят.' }}</small>
    </div>
  </form>
</template>
