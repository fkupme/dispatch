<script lang="ts">
import type { AgentRef, BoardMessage, BoardThread } from '#shared/board'
import { ASSUMED_MESSAGE, MESSAGE_TYPE, firstLine, when } from '~/utils/format'

/**
 * Одна фраза о сообщении для списков и цитат. Выжимке верим, только когда она готова:
 * у сообщения владельца, у готовящейся и у ошибочной выжимки берём первую строку оригинала.
 */
export function messageGist(m: BoardMessage): string {
  return m.from === 'you' || m.summaryState !== 'ready' || !m.summary ? firstLine(m.body) : m.summary
}

/** Адресат «всем в ветке» в поле ответа: такое сообщение уходит без адресата, участников ветки находит сервер. */
export const SEND_TO_ALL = 'all'

/**
 * Черновик ответа владельца по веткам: на какое сообщение он отвечает, кому пишет и что уже написано за него.
 * Состояние общее, потому что «Ответить» нажимают и на других экранах, а поле ответа живёт в ленте.
 */
export function useReplyDraft() {
  /** Номер ветки → номер сообщения, на которое отвечаем. */
  const replyTo = useState<Record<number, number>>('feedReplyTo', () => ({}))
  /** Номер ветки → выбранный адресат: агент или SEND_TO_ALL. */
  const sendTo = useState<Record<number, AgentRef>>('feedSendTo', () => ({}))
  /**
   * Номер ветки → готовый текст, который другой экран кладёт в поле ответа: например, просьба
   * оркестратору развязать круг ожидания. Поле забирает текст один раз и стирает запись.
   */
  const draftText = useState<Record<number, string>>('feedDraftText', () => ({}))
  /** Ветка, в поле ответа которой нужно поставить курсор. Лента забирает значение и обнуляет его. */
  const focusThread = useState<number | null>('feedFocusThread', () => null)
  return { replyTo, sendTo, draftText, focusThread }
}

const FLAG_REASONS = ['Упущено важное', 'Другой смысл', 'Этого не было'] as const
</script>

<script setup lang="ts">
// Сообщение в ленте. Кто, кому, тип, ссылки и время берутся из данных.
// Крупная фраза ниже — выжимка модели, оригинал раскрывается на месте.
const props = defineProps<{
  message: BoardMessage
  thread: BoardThread
  /** Показать ссылку на ветку: нужно там, где сообщение стоит вне своей ветки. */
  showThread?: boolean
}>()

const emit = defineEmits<{
  /** Владелец нажал «Ответить». Переход в ветку и цитату компонент делает сам. */
  reply: [message: BoardMessage]
  /** Выжимка помечена ошибочной. */
  flagged: [message: BoardMessage, reason: string]
}>()

const { board, agent, name, assumption, flagSummary } = useBoard()
const { openOriginals, showToast } = useUi()
const { replyTo, sendTo, focusThread } = useReplyDraft()
const route = useRoute()

/** У какого сообщения открыт вопрос «Что не так?». Как в макете, он один на весь экран. */
const askingId = useState<number | null>('summaryAsking', () => null)

const m = computed(() => props.message)
const now = computed(() => board.value?.now ?? m.value.at)
const own = computed(() => m.value.from === 'you')
// Сообщение о допущении показываем с меткой «решил сам», каким бы типом агент его ни отправил.
const type = computed(() => (m.value.assumption != null ? ASSUMED_MESSAGE : MESSAGE_TYPE[m.value.type]))
/** Допущение, о котором это сообщение, агенты отозвали: владельцу говорим об этом здесь, а не новым сообщением. */
const withdrawn = computed(() => assumption(m.value.assumption)?.withdrawn ?? null)
const flagged = computed(() => m.value.summaryState === 'flagged')
const pending = computed(() => m.value.summaryState === 'pending')
const open = computed(() => Boolean(openOriginals.value[m.value.id]) || flagged.value)
const asking = computed(() => askingId.value === m.value.id)
const toNames = computed(() => (m.value.to.length ? m.value.to.map((t) => name(t)).join(', ') : 'всем в ветке'))
const lines = computed(() => m.value.body.split('\n'))

/** Сообщение, на которое это отвечает. Обычно оно в той же ветке. */
const quoted = computed<BoardMessage | undefined>(() => {
  const id = m.value.replyTo
  if (id === null) return undefined
  const here = props.thread.messages.find((x) => x.id === id)
  if (here) return here
  for (const t of board.value?.threads ?? []) {
    const found = t.messages.find((x) => x.id === id)
    if (found) return found
  }
  return undefined
})

/** Отвечать можно постоянному агенту: временный помощник пишет только родителю, а у хаба нет адреса. */
const canReply = computed(() => {
  const from = m.value.from
  if (!from || from === 'you') return false
  const sender = agent(from)
  return Boolean(sender) && sender?.kind !== 'sub'
})

/**
 * Отметка доставки у сообщения владельца. Тех, кто получил, только считаем; по именам называем тех,
 * до кого ещё не дошло. Пусто, если хаб не назвал ни одного получателя.
 */
const deliveryText = computed(() => {
  const all = m.value.delivery
  const [only] = all
  if (!only) return ''
  const got = all.filter((d) => d.state === 'delivered').length
  const left = all.filter((d) => d.state !== 'delivered')
  // Отмена снимает все недоставленные копии разом: если ждущих не осталось, остаток отменён.
  const stopped = left.length > 0 && left.every((d) => d.state === 'cancelled')
  if (all.length < 2) return stopped ? 'Отменено до доставки' : got ? `Доставлено: ${name(only.to)}` : 'Отправляется'
  if (!got) return stopped ? 'Отменено до доставки' : `Отправляется, адресатов ${all.length}`
  if (!left.length) return `Доставлено всем, ${all.length}`
  return `Доставлено ${got} из ${all.length}. ${stopped ? 'Отменено' : 'Ещё не получили'}: ${left.map((d) => name(d.to)).join(', ')}`
})

const flagMark = computed(() => {
  // Причину называет доска. Без причины выжимку помечают только в обход дашборда.
  const reason = m.value.flagReason
  return reason ? `Вы отметили: ${reason.toLowerCase()}` : 'Вы отметили выжимку ошибочной'
})

const replyButton = ref<HTMLButtonElement | null>(null)

function toggle(): void {
  openOriginals.value = { ...openOriginals.value, [m.value.id]: !openOriginals.value[m.value.id] }
}

function ask(): void {
  askingId.value = asking.value ? null : m.value.id
}

async function flag(reason: string): Promise<void> {
  askingId.value = null
  try {
    await flagSummary(props.thread.system, m.value.id, reason)
  } catch (e) {
    showToast((e as Error).message)
    return
  }
  emit('flagged', m.value, reason)
  // Кнопка причины исчезла вместе с вопросом: фокус не должен пропасть.
  await nextTick()
  replyButton.value?.focus()
}

async function reply(): Promise<void> {
  const from = m.value.from
  if (!from || from === 'you') return
  const id = props.thread.id
  replyTo.value = { ...replyTo.value, [id]: m.value.id }
  sendTo.value = { ...sendTo.value, [id]: from }
  focusThread.value = id
  emit('reply', m.value)
  const path = `/feed/${id}`
  if (route.path !== path) await navigateTo(path)
}

onBeforeUnmount(() => {
  if (asking.value) askingId.value = null
})
</script>

<template>
  <article :id="`m-${m.id}`" class="msg" :class="[`y-${type.cls}`, { cancelled: m.cancelled }]" :data-flip="m.id">
    <header class="mh">
      <UiFace :who="m.from" />
      <b>{{ own ? 'Вы' : name(m.from) }}</b>
      <UiIc name="to" />
      <span class="mto" :class="{ you: m.to.includes('you') }">{{ toNames }}</span>
      <span class="ty"><UiIc :name="type.icon" />{{ type.label }}</span>
      <span class="mls">
        <NuxtLink v-if="m.assumption != null" class="ref" :to="`/assume/${m.assumption}`">Д-{{ m.assumption }}</NuxtLink>
        <UiRefLink v-for="r in m.refs" :key="r" :system="thread.system" :id="r" />
      </span>
      <NuxtLink v-if="showThread" class="mth" :to="`/feed/${thread.id}`">{{ thread.title }}</NuxtLink>
      <time :datetime="m.at">{{ when(m.at, now) }}</time>
    </header>

    <p v-if="quoted" class="rq">{{ name(quoted.from) }}, {{ when(quoted.at, now) }}: {{ messageGist(quoted) }}</p>
    <p v-if="own" class="mx own">{{ m.body }}</p>
    <p v-else-if="pending" class="mx raw">{{ firstLine(m.body) }}</p>
    <p v-else-if="flagged" class="mx off"><s>{{ m.summary }}</s></p>
    <p v-else class="mx">{{ m.summary ?? firstLine(m.body) }}</p>

    <footer v-if="own" class="mf">
      <span v-if="deliveryText" class="mk">{{ deliveryText }}</span>
    </footer>
    <footer v-else class="mf">
      <span v-if="withdrawn" class="mk b">Допущение отозвано: {{ withdrawn.reason }}</span>
      <span v-if="pending" class="mk w"><i class="dots"><b /><b /><b /></i>Первая строка оригинала. Выжимка готовится</span>
      <span v-else-if="flagged" class="mk b">{{ flagMark }}</span>
      <span v-else class="mk">Выжимка</span>
      <template v-if="!flagged">
        <button class="lk" type="button" :aria-expanded="open" @click="toggle">
          {{ open ? 'Свернуть оригинал' : 'Оригинал' }}
        </button>
        <button v-if="m.summaryState === 'ready'" class="lk q" type="button" :aria-expanded="asking" @click="ask">
          Выжимка неверна
        </button>
      </template>
      <button v-if="canReply" ref="replyButton" class="lk q" type="button" @click="reply">Ответить</button>
    </footer>

    <div v-if="asking" class="why" role="group" aria-label="Что не так с выжимкой">
      Что не так?
      <button v-for="w in FLAG_REASONS" :key="w" class="chip" type="button" @click="flag(w)">
        {{ w }}
      </button>
    </div>

    <div v-if="open" class="orig">
      <span>Оригинал, {{ own ? 'вы' : name(m.from) }}</span>
      <p>
        <template v-for="(line, i) in lines" :key="i"><br v-if="i" />{{ line }}</template>
      </p>
    </div>
  </article>
</template>
