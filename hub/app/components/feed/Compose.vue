<script setup lang="ts">
import type { BoardMessage, BoardThread } from '#shared/board'
import { SEND_TO_ALL, messageGist, useReplyDraft } from '~/components/ui/MessageItem.vue'
import { when } from '~/utils/format'

// Поле ответа владельца внизу ветки: кому, цитата сообщения, на которое он отвечает, и текст.
const props = defineProps<{ thread: BoardThread }>()
const emit = defineEmits<{
  /** Сообщение принято хабом, доска уже перечитана. */
  sent: [messageId: number]
}>()

const { board, offline, agent, name, say } = useBoard()
const { showToast } = useUi()
const { replyTo, sendTo, draftText } = useReplyDraft()

const text = ref('')
const sending = ref(false)
const form = ref<HTMLFormElement | null>(null)
const area = ref<HTMLTextAreaElement | null>(null)

const orchestrator = computed(() => board.value?.systems.find((s) => s.id === props.thread.system)?.orchestrator ?? null)

/** Писать можно постоянным участникам ветки. Оркестратор системы есть в списке всегда и стоит первым, если в ветке не писал. */
const recipients = computed<Array<[value: string, label: string]>>(() => {
  const ids = props.thread.participants.filter((id) => {
    if (id === 'you') return false
    const a = agent(id)
    return Boolean(a) && a?.kind !== 'sub'
  })
  const first = orchestrator.value
  if (first && agent(first) && !ids.includes(first)) ids.unshift(first)
  return ids.map((id) => [id, name(id)])
})

/** Список «Кому»: когда писать есть кому больше одного, последней строкой идёт «всем в ветке». */
const options = computed<Array<[value: string, label: string]>>(() =>
  recipients.value.length > 1 ? [...recipients.value, [SEND_TO_ALL, `всем в ветке, ${recipients.value.length}`]] : recipients.value,
)

const to = computed<string>({
  get() {
    const known = (id: string | null | undefined) => (id && options.value.some((r) => r[0] === id) ? id : undefined)
    return known(sendTo.value[props.thread.id]) ?? known(orchestrator.value) ?? recipients.value[0]?.[0] ?? ''
  },
  set(id) {
    sendTo.value = { ...sendTo.value, [props.thread.id]: id }
  },
})

const quoted = computed<BoardMessage | undefined>(() => {
  const id = replyTo.value[props.thread.id]
  return id === undefined ? undefined : props.thread.messages.find((m) => m.id === id)
})

// Другой экран мог положить в поле готовый текст: забираем его один раз.
watch(
  () => draftText.value[props.thread.id],
  (prepared) => {
    if (prepared === undefined) return
    text.value = prepared
    const rest = { ...draftText.value }
    delete rest[props.thread.id]
    draftText.value = rest
  },
  { immediate: true },
)

function clearReply(): void {
  const rest = { ...replyTo.value }
  delete rest[props.thread.id]
  replyTo.value = rest
}

function unreply(): void {
  clearReply()
  area.value?.focus()
}

/** Ставит курсор в поле и показывает форму целиком: так начинается ответ на сообщение. */
function focusEnd(): void {
  const field = area.value
  if (field) {
    field.focus({ preventScroll: true })
    // Курсор в конец: в поле уже может стоять готовый текст.
    field.setSelectionRange(field.value.length, field.value.length)
  }
  form.value?.scrollIntoView({ block: 'end' })
}

async function submit(): Promise<void> {
  const value = text.value.trim()
  if (!value) {
    area.value?.focus()
    return
  }
  if (sending.value) return
  sending.value = true
  // «Всем в ветке» уходит без адресата: сервер сам разошлёт сообщение участникам ветки.
  const recipient = to.value === SEND_TO_ALL ? undefined : agent(to.value)?.name
  try {
    const sent = await say(props.thread.system, {
      thread: props.thread.id,
      reply_to: quoted.value?.id,
      to: recipient ? [recipient] : undefined,
      // Тип владелец не выбирает: фраза с вопросительным знаком в конце уходит вопросом.
      type: value.endsWith('?') ? 'question' : 'note',
      text: value,
    })
    text.value = ''
    clearReply()
    emit('sent', sent.id)
  } catch (e) {
    showToast((e as Error).message)
  } finally {
    sending.value = false
  }
  // Кнопка на время отправки была выключена: возвращаем фокус в поле уже после перерисовки.
  await nextTick()
  area.value?.focus({ preventScroll: true })
}

function onEnter(e: KeyboardEvent): void {
  if (e.metaKey || e.ctrlKey) form.value?.requestSubmit()
}

defineExpose({ focusEnd })
</script>

<template>
  <form ref="form" class="cmp" @submit.prevent="submit">
    <UiSelectBox v-if="options.length" v-model="to" label="Кому" :options="options" />
    <p v-if="quoted" class="rq">
      {{ name(quoted.from) }}, {{ when(quoted.at, board?.now ?? quoted.at) }}: {{ messageGist(quoted) }}
      <button type="button" class="ib" aria-label="Не отвечать на это сообщение" @click="unreply"><UiIc name="x" /></button>
    </p>
    <label class="fld"><span>Сообщение</span><textarea ref="area" v-model="text" rows="2" required @keydown.enter="onEnter" /></label>
    <button class="bt big snd" :disabled="offline || sending">Отправить</button>
  </form>
</template>
