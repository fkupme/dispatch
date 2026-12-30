<script setup lang="ts">
import type { BoardMessage, BoardThread } from '#shared/board'
import { useReplyDraft } from '~/components/ui/MessageItem.vue'
import { dayMonth, hm, when } from '~/utils/format'

// Экран «Сообщения»: слева ветки, в середине лента или одна ветка с полем ответа, справа справка.
// Разметка повторяет функцию vFeed принятого макета.

// Одна страница на все ветки: при переходе между ветками отбор, прокрутка списка и фокус в нём остаются на месте.
definePageMeta({ key: 'feed' })

type Filter = 'all' | 'talk' | 'stop' | 'you'
const FILTERS: Array<[Filter, string]> = [
  ['all', 'Все'],
  ['talk', 'Споры'],
  ['stop', 'Мешает'],
  ['you', 'Вам'],
]
const MATCH: Record<Filter, (t: BoardThread) => boolean> = {
  all: () => true,
  talk: (t) => Boolean(t.dispute),
  stop: (t) => t.messages.some((m) => m.type === 'blocker'),
  you: (t) => t.messages.some((m) => m.to.includes('you')),
}

const { board, sys, inSys, thread, task, setSystem, systemName } = useBoard()
const { focusThread } = useReplyDraft()
const route = useRoute()
const router = useRouter()

const filter = ref<Filter>('all')
/** 'all' или агент, чьи ветки показываем. */
const who = ref('all')

const routeId = computed<number | null>(() => {
  const raw = route.params.id
  const id = Number(Array.isArray(raw) ? raw[0] : raw)
  return Number.isInteger(id) && id > 0 ? id : null
})

/** Открытая ветка. Ветки нет или она из другой системы — показываем всю ленту. */
const one = computed<BoardThread | null>(() => {
  const t = thread(routeId.value)
  return t && inSys(t) ? t : null
})

/** Задача открытой ветки: её состояние стоит в шапке. */
const about = computed(() => (one.value ? task(one.value.system, one.value.task) : undefined))

const people = computed<Array<[value: string, label: string]>>(() => [
  ['all', 'все'],
  ...(board.value?.agents ?? []).filter((a) => inSys(a) && a.kind !== 'sub').map((a): [string, string] => [a.id, a.name]),
])

const base = computed(() =>
  (board.value?.threads ?? []).filter(
    (t) => inSys(t) && (who.value === 'all' || t.messages.some((m) => m.from === who.value || m.to.includes(who.value))),
  ),
)
const counts = computed(() => FILTERS.map(([key]) => base.value.filter(MATCH[key]).length))
const threads = computed(() =>
  base.value.filter(MATCH[filter.value]).sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt)),
)

/** Есть ли в выбранной системе хоть одна ветка. От этого зависит, что написать на пустом месте: «нет по отбору» или «ещё нет». */
const hasThreads = computed(() => (board.value?.threads ?? []).some(inSys))

/** Вся лента: сообщения отобранных веток, сначала новое. */
const feed = computed<Array<{ m: BoardMessage; t: BoardThread }>>(() =>
  threads.value.flatMap((t) => t.messages.map((m) => ({ m, t }))).sort((a, b) => Date.parse(b.m.at) - Date.parse(a.m.at)),
)

/** После какого по счёту сообщения ленты стоит черта «было без вас»: выше неё всё пришло после последнего просмотра. */
const cutAfter = computed(() => {
  const seen = board.value?.seenAt
  if (!seen) return 0
  const from = Date.parse(seen)
  return feed.value.filter((x) => Date.parse(x.m.at) >= from).length
})

const leftAt = computed(() => {
  const b = board.value
  if (!b?.seenAt) return ''
  return when(b.seenAt, b.now) === hm(b.seenAt) ? `в ${hm(b.seenAt)}` : `${dayMonth(b.seenAt)} в ${hm(b.seenAt)}`
})

// Отбор меняет список без анимации: под новый отбор список сообщений собирается заново.
const flipKey = computed(() => (one.value ? `t${one.value.id}` : `all|${filter.value}|${who.value}|${sys.value}`))

// ---------- система ----------

// Систему меняет владелец в шапке или сам экран, когда ветку открыли по прямой ссылке при другой системе.
// adopted — система, на которую переключился экран: такую смену за выбор владельца не считаем.
let adopted: string | null = null
watch(sys, (value) => {
  const mine = adopted === value
  adopted = null
  who.value = 'all'
  // Владелец сменил систему: открытая ветка закрывается, как в макете.
  if (!mine && routeId.value !== null) void router.replace('/feed')
})
watch(
  routeId,
  (id) => {
    const t = thread(id)
    if (t && sys.value !== 'all' && t.system !== sys.value) {
      adopted = t.system
      setSystem(t.system)
    }
  },
  { immediate: true },
)

// ---------- фокус и прокрутка ----------

const page = ref<HTMLElement | null>(null)
const sheet = ref<HTMLElement | null>(null)
const side = ref<HTMLElement | null>(null)
const compose = ref<{ focusEnd: () => void } | null>(null)

/** «Ответить» нажали на сообщении этой ветки: ставим курсор в поле ответа. */
async function takeReplyFocus(): Promise<boolean> {
  if (focusThread.value === null || focusThread.value !== one.value?.id) return false
  focusThread.value = null
  await nextTick()
  compose.value?.focusEnd()
  return true
}

watch(
  [routeId, focusThread],
  ([id], [oldId]) => {
    if (id !== oldId) {
      if (sheet.value) sheet.value.scrollTop = 0
      if (side.value) side.value.scrollTop = 0
    }
    void takeReplyFocus()
  },
  { flush: 'post' },
)

onMounted(async () => {
  if (await takeReplyFocus()) return
  // На экран перешли с клавиатуры из другого раздела: читать начинают с заголовка.
  const active = document.activeElement
  if (active && active !== document.body && !page.value?.contains(active)) page.value?.querySelector<HTMLElement>('h1')?.focus()
})

/** Стрелки вверх и вниз в списке веток открывают соседнюю ветку и оставляют фокус в списке. */
function onListKey(e: KeyboardEvent): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const link = (e.target as HTMLElement).closest<HTMLElement>('[data-nav]')
  const list = e.currentTarget as HTMLElement
  if (!link) return
  e.preventDefault()
  const links = [...list.querySelectorAll<HTMLElement>('[data-nav]')]
  const next = links[links.indexOf(link) + (e.key === 'ArrowDown' ? 1 : -1)]
  if (!next) return
  next.focus()
  void router.replace(next.dataset.nav || '/feed')
}

// ---------- объявления для программ чтения с экрана ----------

const said = ref('')
function announce(text: string): void {
  said.value = ''
  setTimeout(() => (said.value = text), 30)
}

async function onSent(id: number): Promise<void> {
  await nextTick()
  document.getElementById(`m-${id}`)?.scrollIntoView({ block: 'nearest' })
  announce('Отправлено')
}
const onFlagged = () => announce('Выжимка отмечена неверной, показан оригинал')
</script>

<template>
  <div ref="page" class="cols feed">
    <div class="pane tlist">
      <div class="flt">
        <div class="seg" role="group" aria-label="Какие ветки">
          <button v-for="([key, label], i) in FILTERS" :key="key" type="button" :aria-pressed="filter === key" @click="filter = key">
            {{ label }}<b>{{ counts[i] }}</b>
          </button>
        </div>
        <UiSelectBox v-model="who" label="Кто пишет" :options="people" />
      </div>
      <div data-list @keydown="onListKey">
        <NuxtLink class="ti all" to="/feed" data-nav="/feed" :aria-current="one ? undefined : 'true'">
          <span class="tt"><b>Вся лента</b></span>
        </NuxtLink>
        <FeedThreadRow v-for="t in threads" :key="t.id" :thread="t" :current="one?.id === t.id" />
        <p v-if="!threads.length" class="nil">{{ hasThreads ? 'По этому отбору веток нет.' : 'Веток ещё нет.' }}</p>
      </div>
    </div>

    <main id="main" ref="sheet" class="sheet">
      <template v-if="one">
        <header class="fh">
          <div>
            <!-- В шапке ветки название системы полное: короткое из UiSysTag оставлено для тесных строк списка. -->
            <p class="dm"><span v-if="sys === 'all'" class="sysn">{{ systemName(one.system) }}</span><span v-if="one.task">{{ one.task }}</span></p>
            <h1 tabindex="-1">{{ one.title }}</h1>
          </div>
          <UiStatusTag v-if="about" :status="about.status" />
        </header>
        <FeedDispute :thread="one" />
        <FeedFlip :key="flipKey" class="ms">
          <UiMessageItem v-for="m in one.messages" :key="m.id" :message="m" :thread="one" @flagged="onFlagged" />
        </FeedFlip>
        <FeedCompose :key="one.id" ref="compose" :thread="one" @sent="onSent" />
        <div class="under side2"><FeedBrief :thread="one" /></div>
      </template>
      <template v-else>
        <header class="fh">
          <div><h1 tabindex="-1">Вся лента</h1></div>
          <p>Сначала новое</p>
        </header>
        <FeedFlip :key="flipKey" class="ms">
          <template v-for="(x, i) in feed" :key="x.m.id">
            <UiMessageItem :message="x.m" :thread="x.t" show-thread @flagged="onFlagged" />
            <p v-if="i + 1 === cutAfter" class="cut">Вы ушли {{ leftAt }}. Всё, что выше, было без вас</p>
          </template>
          <p v-if="!feed.length" class="nil">
            {{ hasThreads ? 'По этому отбору сообщений нет.' : 'Сообщений ещё нет. Переписка агентов появится здесь сама.' }}
          </p>
        </FeedFlip>
      </template>
    </main>

    <aside ref="side" class="pane side">
      <FeedBrief v-if="one" :thread="one" />
      <FeedLegend v-else />
    </aside>

    <p id="say" aria-live="polite">{{ said }}</p>
  </div>
</template>
