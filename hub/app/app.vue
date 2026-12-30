<script setup lang="ts">
import { SECTIONS, type Section, dayMonth, hm, pl } from '~/utils/format'

// Оболочка дашборда: шапка с системами, связью, лимитом и темой, рейка разделов и место под экран.
// Разметка и классы повторяют принятый макет (docs/design), стили лежат в assets/css/dashboard.css.
const { board, sys, gate, offline, load, connect, login, setSystem, waitingForOwner, holders, inSys, waitRings } = useBoard()
const { toast, runUndo, hideToast } = useUi()
const route = useRoute()

const section = computed<Section>(() => {
  const first = route.path.split('/')[1]
  return (SECTIONS.find(([k]) => k === first)?.[0] ?? 'decide') as Section
})

// ---------- тема: выбор запоминается ----------
const theme = useState<'light' | 'dark'>('theme', () => 'light')
function applyTheme(value: 'light' | 'dark', remember: boolean): void {
  theme.value = value
  document.documentElement.dataset.theme = value
  if (remember) localStorage.setItem('hub-theme', value)
}

// ---------- вход ----------
const token = ref('')
const loginError = ref('')
async function submitLogin(): Promise<void> {
  loginError.value = ''
  try {
    await login(token.value)
    token.value = ''
  } catch (e) {
    loginError.value = (e as Error).message
  }
}

// ---------- счётчики разделов ----------
const counts = computed<Record<Section, number>>(() => {
  const b = board.value
  if (!b) return { decide: 0, assume: 0, feed: 0, agents: 0, queues: 0, tasks: 0, links: 0, quality: 0 }
  return {
    decide: waitingForOwner(sys.value).length,
    assume: b.assumptions.filter((a) => inSys(a) && a.status === 'open').length,
    feed: b.threads.filter((t) => inSys(t) && t.dispute && !t.dispute.ended).length,
    agents: b.agents.filter((a) => inSys(a) && a.state !== 'end' && a.kind !== 'sub').length,
    queues: b.agents.filter((a) => inSys(a) && a.wait && a.state !== 'end').length,
    tasks: b.tasks.filter((t) => inSys(t) && t.status !== 'ACCEPTED' && t.status !== 'STALE').length,
    // У «Связей» и «Качества» счётчика нет: это экраны наблюдения, а не очереди.
    links: 0,
    quality: 0,
  }
})
const COUNT_TIP: Record<Section, string> = {
  decide: 'ждут вас',
  assume: 'не разобрано',
  feed: 'спора',
  agents: 'на связи',
  queues: 'ждут',
  tasks: 'открыто',
  links: '',
  quality: '',
}
/** Сколько агентов ждут друг друга по кругу: у «Очередей» счётчик тогда чёрный. */
const ringed = computed(() => waitRings.value.reduce((n, r) => n + r.length, 0))

const holdText = computed(() => {
  const d = holders.value.direct.length
  const t = holders.value.behind.length
  return { d, t, word: pl(d, 'агент стоит', 'агента стоят', 'агентов стоят') }
})

// ---------- лимит ----------
const limitOpen = ref(false)
const limit = computed(() => board.value?.limit ?? null)
const limitPace = computed(() => {
  const l = limit.value
  if (!l || l.weekPassed === null) return null
  return l.used > l.weekPassed + 3 ? 'быстрее ровного темпа' : l.used < l.weekPassed - 3 ? 'медленнее ровного темпа' : 'ровно по темпу'
})
const resetText = computed(() => (limit.value?.resetsAt ? `${dayMonth(limit.value.resetsAt)}, ${hm(limit.value.resetsAt)}` : null))

const stamp = computed(() => (board.value ? hm(board.value.now) : ''))

useHead(() => {
  const n = waitingForOwner('all').length
  const name = SECTIONS.find(([k]) => k === section.value)?.[1] ?? ''
  return { title: `${n ? `(${n}) ` : ''}${name} — Диспетчерская` }
})

// ---------- подсказки у меток и полос: атрибут data-tip="заголовок|текст" ----------
const tip = ref<{ title: string; text: string; left: number; top: number } | null>(null)
const tipBox = ref<HTMLElement | null>(null)
async function onTip(e: Event): Promise<void> {
  const target = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-tip]')
  if (!target) {
    tip.value = null
    return
  }
  const [title = '', text = ''] = (target.dataset.tip ?? '').split('|')
  tip.value = { title, text, left: 0, top: 0 }
  await nextTick()
  const box = tipBox.value
  if (!box || !tip.value) return
  const r = target.getBoundingClientRect()
  const pointerX = target.classList.contains('sg') && e instanceof PointerEvent && e.clientX ? e.clientX : r.left + r.width / 2
  tip.value = {
    title,
    text,
    left: Math.max(8, Math.min(innerWidth - box.offsetWidth - 8, pointerX - box.offsetWidth / 2)),
    top: r.top - box.offsetHeight - 8 < 4 ? r.bottom + 8 : r.top - box.offsetHeight - 8,
  }
}
const hideTip = () => (tip.value = null)

function onDocClick(e: MouseEvent): void {
  if (limitOpen.value && !(e.target as HTMLElement).closest('.pop, .lim')) limitOpen.value = false
}
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && limitOpen.value) limitOpen.value = false
}

onMounted(async () => {
  const saved = localStorage.getItem('hub-theme')
  applyTheme(saved === 'dark' || saved === 'light' ? saved : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', false)
  const savedSystem = localStorage.getItem('hub-system')
  if (savedSystem) sys.value = savedSystem
  document.addEventListener('pointerover', onTip)
  document.addEventListener('focusin', onTip)
  document.addEventListener('scroll', hideTip, true)
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onKey)
  await load()
  if (gate.value === 'ok') connect()
  // Выбранной системы больше нет: возвращаемся ко всем.
  if (board.value && sys.value !== 'all' && !board.value.systems.some((s) => s.id === sys.value)) setSystem('all')
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerover', onTip)
  document.removeEventListener('focusin', onTip)
  document.removeEventListener('scroll', hideTip, true)
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <form v-if="gate === 'login'" class="gate" @submit.prevent="submitLogin">
    <h1>Диспетчерская</h1>
    <p>Вход по ключу владельца. Это значение HUB_OWNER_TOKEN из настроек хаба.</p>
    <label for="owner-token">Ключ владельца</label>
    <input id="owner-token" v-model="token" type="password" autocomplete="current-password" required />
    <button class="bt" type="submit">Войти</button>
    <p v-if="loginError" class="err" role="alert">{{ loginError }}</p>
  </form>

  <template v-else>
    <header id="top">
      <NuxtLink class="logo" to="/decide" aria-label="Диспетчерская, на главный экран">
        <svg viewBox="0 0 28 20" aria-hidden="true"><path d="M2 5h9l6 10h9M2 15h6" /><circle cx="21" cy="5" r="3" /></svg>
        <b>Диспетчерская</b>
      </NuxtLink>

      <nav class="sys" aria-label="Система">
        <button type="button" :aria-pressed="sys === 'all'" title="Все системы" @click="setSystem('all')"><span>Все системы</span></button>
        <button
          v-for="s in board?.systems ?? []"
          :key="s.id"
          type="button"
          :aria-pressed="sys === s.id"
          :title="s.name"
          @click="setSystem(s.id)"
        >
          <span>{{ s.name }}</span>
          <b v-if="waitingForOwner(s.id).length" class="n you" :aria-label="`ждут вас: ${waitingForOwner(s.id).length}`">{{ waitingForOwner(s.id).length }}</b>
          <b v-else class="n" aria-label="вас не ждут">0</b>
        </button>
      </nav>

      <div class="tr">
        <span class="link" :class="{ bad: offline }" role="status" :title="offline ? 'Нет связи' : `На связи, данные на ${stamp}`">
          <UiLamp :state="offline ? 'mute' : 'work'" />
          <span>{{ offline ? `Нет связи, данные на ${stamp}` : `На связи, ${stamp}` }}</span>
        </span>

        <button
          class="lim"
          type="button"
          :aria-expanded="limitOpen"
          :aria-label="limit ? `Недельный лимит: ${limit.used} %` : 'Недельный лимит: нет данных'"
          @click="limitOpen = !limitOpen"
        >
          <span>Неделя <b>{{ limit ? `${limit.used} %` : '—' }}</b></span>
          <span class="bar"><i :style="{ width: `${limit?.used ?? 0}%` }" /><u v-if="limit?.weekPassed != null" :style="{ left: `${limit.weekPassed}%` }" /></span>
          <span v-if="resetText" class="rs">сброс {{ resetText }}</span>
        </button>

        <button
          class="ib"
          type="button"
          :aria-label="theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'"
          :title="theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'"
          @click="applyTheme(theme === 'dark' ? 'light' : 'dark', true)"
        >
          <UiIc name="sun" />
        </button>
      </div>

      <div id="p-lim" class="pop" :hidden="!limitOpen">
        <h3>Недельный лимит подписки</h3>
        <template v-if="limit">
          <p>
            <b>{{ limit.used }} %</b> израсходовано<template v-if="limit.weekPassed != null">, прошло {{ limit.weekPassed }} % недели. Идём {{ limitPace }}</template>.
            <template v-if="resetText"> Сброс {{ resetText }}.</template>
          </p>
          <p>Расход сообщил агент в {{ hm(limit.reportedAt) }}, {{ dayMonth(limit.reportedAt) }}. Хаб сам лимит не видит.</p>
        </template>
        <p v-else>Агенты ещё не сообщали расход. Оркестратор передаёт его командой hub usage.</p>
      </div>
    </header>

    <div id="rail">
      <nav aria-label="Разделы">
        <NuxtLink v-for="[key, title] in SECTIONS" :key="key" :to="`/${key}`" :aria-current="section === key ? 'page' : undefined">
          <UiIc :name="key" /><span>{{ title }}</span>
          <b
            v-if="counts[key]"
            class="n"
            :class="{ you: key === 'decide', talk: key === 'feed', stop: key === 'queues' && ringed }"
            :title="key === 'queues' && ringed ? `${ringed} ждут друг друга` : `${counts[key]} ${COUNT_TIP[key]}`"
          >{{ counts[key] }}</b>
        </NuxtLink>
      </nav>
      <div class="hold">
        <p v-if="holdText.d">
          <b>{{ holdText.d }}</b> {{ holdText.word }} из-за вас<template v-if="holdText.t">, ещё <b>{{ holdText.t }}</b> — следом за {{ holdText.d > 1 ? 'ними' : 'ним' }}</template>.
        </p>
        <p v-else>Из-за вас никто не стоит.</p>
      </div>
    </div>

    <div id="view" :class="[`v-${section}`, { off: offline }]">
      <p v-if="offline" class="offb"><UiIc name="stop" />Связь с сервером пропала в {{ stamp }}. Экран показывает последнее, что пришло. Ответить можно после восстановления.</p>
      <NuxtPage v-if="board" />
    </div>

    <div v-if="toast" id="toast" role="status">
      <p>{{ toast.text }}</p>
      <button v-if="toast.undo" type="button" @click="runUndo"><UiIc name="undo" />Отменить</button>
      <button class="ib" type="button" aria-label="Закрыть" @click="hideToast"><UiIc name="x" /></button>
    </div>
    <div v-if="tip" id="tip" ref="tipBox" role="tooltip" :style="{ left: `${tip.left}px`, top: `${tip.top}px` }"><b>{{ tip.title }}</b>{{ tip.text }}</div>
  </template>
</template>
