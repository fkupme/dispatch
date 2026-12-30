<script setup lang="ts">
import type { BoardAgent, BoardAssumption } from '#shared/board'
import { TOUCH_DEPTH, dayMonth, dur, minutesBetween, pl, when } from '~/utils/format'
import { decidePath, heldAsks } from './-asks'

// Карточка агента справа от графика: что делает, кого ждёт, о чём спрашивает владельца, кто ждёт его,
// задача, что решил сам, скиллы, откуда взялся. Повторяет agentCard из принятого макета (docs/design/mockup.js).
const props = defineProps<{
  agent: BoardAgent
  /** Карточка родителя под справкой временного помощника: без поля для письма, допущений и списка заведённых. */
  asParent?: boolean
}>()

const { board, offline, agent: findAgent, task: findTask, thread: findThread, decision, name, rootOf, waitRings, say } = useBoard()
const { showToast } = useUi()

const a = computed(() => props.agent)
const now = computed(() => board.value?.now ?? new Date().toISOString())
const since = (iso: string): string => dur(minutesBetween(iso, now.value))
const agentPath = (id: string): string => `/agents/${encodeURIComponent(id)}`
/** Ставит точку в конце фразы, если автор её не поставил. */
const sentence = (text: string): string => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`)

// ---------- состояние ----------
/** С какого момента агент молчит: молчание — это отсутствие событий от сессии. */
const muteSince = computed(() => a.value.lastSeen ?? a.value.lastSaid)

const headline = computed(() => {
  const waited = a.value.wait ? ` ${since(a.value.wait.since)}` : ''
  switch (a.value.state) {
    case 'work':
      return 'Работает'
    case 'you':
      return `Ждёт вас${waited}`
    case 'wait':
      return `Ждёт${waited}`
    case 'queue':
      return `В очереди${waited}`
    case 'mute':
      return muteSince.value ? `Молчит ${since(muteSince.value)}` : 'Молчит'
    case 'end':
      return 'Закончил'
    default:
      return 'Свободен'
  }
})

/** Круг взаимного ожидания, в который упирается цепочка агента: он сам в круге или стоит следом за ним. */
const ring = computed<BoardAgent[] | null>(() => {
  const seen = new Set<string>()
  let x: BoardAgent | undefined = a.value
  while (x?.wait && !seen.has(x.id)) {
    const id = x.id
    const found = waitRings.value.find((r) => r.some((m) => m.id === id))
    if (found) return found
    seen.add(id)
    x = findAgent(x.wait.to)
  }
  return null
})

/** Что стоит за коллегой, которого ждёт агент: там ждут владельца или там круг, который сам не разойдётся. */
const waitTail = computed(() => {
  const w = a.value.wait
  if (!w || w.to === 'you' || w.to === 'queue') return ''
  if (ring.value) {
    const inside = ring.value.some((m) => m.id === a.value.id)
    return ` ${name(w.to)} тоже стоит: ${inside ? 'они ждут друг друга' : 'там ждут друг друга'}.`
  }
  return rootOf(a.value) === 'you' ? ' А там ждут вас.' : ''
})

const saidText = computed(() => {
  if (!a.value.lastSaid) return null
  const minutes = minutesBetween(a.value.lastSaid, now.value)
  return Math.round(minutes) < 1 ? 'Написано только что' : `Написано ${dur(minutes)} назад`
})
const muteAfter = computed(() => {
  const n = board.value?.muteAfterMin ?? 0
  return `${n} ${pl(n, 'минута', 'минуты', 'минут')}`
})

// ---------- вопросы владельцу и допущения ----------
/** Вопросы, которые агент держит, не останавливаясь: создать вопрос не значит встать. */
const asks = computed(() =>
  heldAsks(a.value).map((q) => ({ ...q, short: decision(a.value.system, q.key)?.short ?? q.key, to: decidePath(a.value.system, q.key) })),
)

/** Сначала то, что ждёт «да» владельца, потом то, о чём агент сообщил, потом просто записанное. */
const LEVEL_RANK: Record<BoardAssumption['level'], number> = { approve: 3, inform: 2, record: 1 }
/**
 * Неразобранные допущения агента: важные и свежие сверху. На карточке стоят первые два.
 * Разобранных здесь нет, поэтому у строки две подписи из четырёх макетных: «ждёт вас» и «не разобрано».
 */
const assumed = computed(() =>
  (board.value?.assumptions ?? [])
    .filter((x) => x.agent === a.value.id && x.status === 'open')
    .sort((x, y) => LEVEL_RANK[y.level] - LEVEL_RANK[x.level] || Date.parse(y.at) - Date.parse(x.at)),
)
/** Разделы, которые заденет допущение: самые глубокие первыми. */
const touchesOf = (x: BoardAssumption): BoardAssumption['touches'] =>
  [...x.touches].sort((p, q) => TOUCH_DEPTH[q.depth].level - TOUCH_DEPTH[p.depth].level)

/** Журнал допущений, отобранный по этому агенту. */
const openJournal = (): void => void navigateTo({ path: '/assume', query: { agent: a.value.id } })

// ---------- связи ----------
const waiters = computed(() => (board.value?.agents ?? []).filter((x) => x.wait?.to === a.value.id && x.state !== 'end'))
const kids = computed(() => (board.value?.agents ?? []).filter((x) => x.parent === a.value.id))
const task = computed(() => findTask(a.value.system, a.value.task))
/** Ветка задачи агента: туда уходит письмо с карточки. */
const thread = computed(() => findThread(task.value?.thread))

const INHERIT_CLASS = { fork: 'ctx', brief: 'clean' } as const
const inheritClass = (x: BoardAgent): string => (x.inherit ? INHERIT_CLASS[x.inherit] : '')
/** Когда появился заведённый: у временного помощника время запуска, у постоянного агента день. */
const kidBorn = (x: BoardAgent): string => (x.kind === 'sub' ? when(x.born, now.value) : dayMonth(x.born))

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
const origin = computed(() => {
  const d = new Date(a.value.born)
  const lead = `На связи с ${d.getDate()} ${MONTHS[d.getMonth()]}. ${a.value.parent ? 'Родитель: ' : 'Кто запустил: '}`
  const how = a.value.inherit === 'fork' ? ', с памятью родителя' : a.value.inherit === 'brief' ? ', с чистым брифом' : ''
  return { lead, tail: a.value.parent ? `${how}.` : 'вы.' }
})

// ---------- написать агенту ----------
const draft = ref('')
const sending = ref(false)
const field = ref<HTMLTextAreaElement | null>(null)

async function send(): Promise<void> {
  const text = draft.value.trim()
  if (!text) {
    field.value?.focus()
    return
  }
  if (sending.value) return
  sending.value = true
  const title = thread.value?.title
  try {
    await say(a.value.system, {
      to: [a.value.name],
      text,
      type: text.endsWith('?') ? 'question' : 'note',
      // Письмо уходит в ветку задачи агента, как обещает подпись под полем.
      ...(thread.value ? { thread: thread.value.id } : {}),
    })
    draft.value = ''
    showToast(title ? `Отправлено: ${a.value.name}. Ответ придёт в ветку «${title}».` : `Отправлено: ${a.value.name}.`)
  } catch (e) {
    showToast((e as Error).message)
  } finally {
    sending.value = false
    field.value?.focus()
  }
}

function onFieldKey(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') field.value?.form?.requestSubmit()
}
</script>

<template>
  <section class="ah">
    <UiFace :who="a.id" />
    <div>
      <h2>{{ a.name }}</h2>
      <p>{{ a.role }}</p>
    </div>
  </section>

  <section class="now" :class="`b-${a.state}`">
    <p><UiLamp :state="a.state" /><b>{{ headline }}</b></p>
    <p v-if="a.doing">{{ a.doing }}</p>
    <p v-if="a.wait" class="gl">
      <NuxtLink v-if="a.wait.to === 'you'" class="bt you" :to="a.wait.ref ? decidePath(a.system, a.wait.ref) : '/decide'">Ответить: {{ a.wait.why }}</NuxtLink>
      <NuxtLink v-else-if="a.wait.to === 'queue'" class="lk" to="/queues">Посмотреть очередь</NuxtLink>
      <template v-else>Держит <NuxtLink class="lk" :to="agentPath(a.wait.to)">{{ name(a.wait.to) }}</NuxtLink>: {{ sentence(a.wait.why) }}{{ waitTail }}</template>
    </p>
    <p v-if="a.state === 'mute'" class="gl">Числится работающим, но событий нет дольше порога. Порог этой системы — {{ muteAfter }}.</p>
    <p v-else-if="saidText" class="gl">{{ saidText }}</p>
  </section>

  <section v-if="asks.length">
    <h3>{{ a.state === 'work' ? 'Работает, но спрашивает вас' : 'Ещё спрашивает вас' }}</h3>
    <NuxtLink v-for="q in asks" :key="q.key" class="mini you" :to="q.to">
      <b>{{ q.short }}</b><small>ждёт ответа {{ since(q.at) }}</small>
    </NuxtLink>
  </section>

  <section v-if="waiters.length">
    <h3>Кто ждёт этого агента</h3>
    <NuxtLink v-for="x in waiters" :key="x.id" class="mini pp" :to="agentPath(x.id)">
      <UiFace :who="x.id" /><b>{{ x.name }}</b><small v-if="x.wait">{{ since(x.wait.since) }}</small>
    </NuxtLink>
  </section>

  <form v-if="!asParent" class="cmp aw" @submit.prevent="send">
    <label class="fld">
      <span>Написать: {{ a.name }}</span>
      <textarea ref="field" v-model="draft" rows="2" required @keydown="onFieldKey" />
    </label>
    <button class="bt" type="submit" :disabled="offline || sending">Отправить</button>
    <small v-if="thread">Уйдёт в ветку «{{ thread.title }}»</small>
  </form>

  <section v-if="task || a.task">
    <h3>Задача</h3>
    <NuxtLink v-if="task" class="mini" :to="`/tasks/${encodeURIComponent(task.key)}`"><b>{{ task.title }}</b><UiStatusTag :status="task.status" /></NuxtLink>
    <UiRefLink v-else-if="a.task" :id="a.task" :system="a.system" />
  </section>

  <section v-if="assumed.length && !asParent">
    <h3>Решил сам, не разобрано {{ assumed.length }}</h3>
    <NuxtLink v-for="x in assumed.slice(0, 2)" :key="x.id" class="mini al" :to="`/assume/${x.id}`">
      <b>{{ x.text }}</b>
      <small>
        <span v-for="t in touchesOf(x)" :key="t.section" class="uz"><span class="dz" :class="`d${TOUCH_DEPTH[t.depth].level}`" aria-hidden="true"><i /></span>{{ t.section }}</span>
        <span :class="{ youl: x.level === 'approve' }">{{ x.level === 'approve' ? 'ждёт вас' : 'не разобрано' }}</span>
      </small>
    </NuxtLink>
    <button v-if="assumed.length > 2" class="lk" type="button" @click="openJournal">Все допущения этого агента</button>
  </section>

  <section>
    <h3>Скиллы</h3>
    <ul v-if="a.skills.length || a.missing.length" class="sk">
      <li v-for="s in a.skills" :key="s"><UiIc name="ok" />{{ s }}</li>
      <li v-for="s in a.missing" :key="`miss-${s}`" class="ms"><UiIc name="x" />{{ s }}<small>в задании есть, но не загружен</small></li>
    </ul>
    <p v-else class="gl">Ничего не загружено.</p>
  </section>

  <section>
    <h3>Откуда взялся</h3>
    <p class="gl">{{ origin.lead }}<NuxtLink v-if="a.parent" class="lk" :to="agentPath(a.parent)">{{ name(a.parent) }}</NuxtLink>{{ origin.tail }}</p>
    <div v-if="kids.length && !asParent" class="kd">
      <NuxtLink v-for="x in kids" :key="x.id" class="mini" :to="agentPath(x.id)">
        <i class="nd" :class="inheritClass(x)" /><b>{{ x.name }}</b><small>{{ kidBorn(x) }}</small>
      </NuxtLink>
    </div>
  </section>
</template>
