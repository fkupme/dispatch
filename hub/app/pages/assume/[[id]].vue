<script setup lang="ts">
import type { BoardAssumption } from '#shared/board'
import { ASSUME_SCREEN, DEPTHS, type SectionFilter, assumptionLabel, reviewable } from '~/components/assume/-assume'
import { TOUCH_DEPTH, pl } from '~/utils/format'

// Экран «Допущения»: журнал решений, которые команда приняла сама. У каждой системы своя таблица,
// справа карточка выбранного допущения, внизу разбор отмеченного пачкой. Разметка повторяет vAssume макета.

// Ключ страницы постоянный. Иначе Nuxt пересоздаёт страницу при каждой смене строки в адресе,
// и теряются отметки, отбор и начатый комментарий.
definePageMeta({ key: 'assume' })

const { board, sys, offline, inSys, setSystem, agent, name, assumption, reviewAssumptions, undoAssumptionReview } = useBoard()
const { toast, showToast, hideToast } = useUi()
const route = useRoute()
const router = useRouter()

const first = (v: unknown): string | null => {
  const x = Array.isArray(v) ? v[0] : v
  return typeof x === 'string' && x ? x : null
}
const routeId = computed(() => {
  const raw = first(route.params.id)
  return raw && /^\d+$/.test(raw) ? Number(raw) : null
})
/** Допущение из адреса, даже если его сейчас не видно. */
const pointed = computed(() => assumption(routeId.value))

// ---------- что показываем ----------
/** 'all' или идентификатор агента. */
const whose = ref('all')
/** Отбор по разделу одной из таблиц. */
const filter = ref<SectionFilter | null>(null)
const checked = reactive(new Set<number>())
const redoOpen = ref(false)
/** У каких систем раскрыт список разобранных. */
const oldOpen = ref<Record<string, boolean>>({})

const inScope = computed(() => (board.value?.assumptions ?? []).filter(inSys))
const people = computed<Array<[string, string]>>(() =>
  [...new Set(inScope.value.flatMap((a) => (a.agent ? [a.agent] : [])))].map((id): [string, string] => [id, name(id)]),
)
const whoseOptions = computed<Array<[string, string]>>(() => [['all', 'все'], ...people.value])

const base = computed(() => inScope.value.filter((a) => whose.value === 'all' || a.agent === whose.value))
/** Неразобранное, что владелец может принять или вернуть прямо здесь. */
const open = computed(() => base.value.filter(reviewable))
const systems = computed(() => (board.value?.systems ?? []).filter((s) => base.value.some((a) => a.system === s.id)))
const rowsOf = (system: string): BoardAssumption[] => base.value.filter((a) => a.system === system)

const current = computed(() => {
  const a = pointed.value
  return a && base.value.includes(a) ? a : null
})
/** Отмеченное. Отметки тех, что уже разобраны или не видны в выбранной системе, не считаем. */
const picked = computed(() => (board.value?.assumptions ?? []).filter((a) => checked.has(a.id) && reviewable(a) && inSys(a)))

const emptyText = computed(() =>
  inScope.value.length
    ? 'У этого агента допущений нет.'
    : 'Допущений ещё нет. Когда агент решит что-то сам, не спросив, запись появится здесь.',
)

// Карточка агента ведёт сюда с адресом /assume?agent=<агент>: открываемся с отбором по нему, как после выбора в «Чьи».
watch(
  () => first(route.query.agent),
  (id) => {
    if (!id) return
    const who = agent(id)
    if (who && sys.value !== 'all' && who.system !== sys.value) setSystem(who.system)
    whose.value = id
    filter.value = null
    checked.clear()
  },
  { immediate: true },
)
// Сменили агента: прежние отметки к новому списку не относятся.
watch(whose, () => checked.clear())
// Агент пропал из списка (другая система, записи ушли из журнала): отбор по нему показал бы пустой экран.
watch(people, (options) => {
  if (whose.value !== 'all' && !options.some(([id]) => id === whose.value)) whose.value = 'all'
})
// Перешли по ссылке на допущение, которого сейчас не видно: показываем его.
watch(
  routeId,
  () => {
    const a = pointed.value
    if (!a) return
    if (sys.value !== 'all' && a.system !== sys.value) setSystem(a.system)
    if (whose.value !== 'all' && a.agent !== whose.value) whose.value = 'all'
  },
  { immediate: true },
)
// Сменили систему, а допущение из адреса в неё не входит: адрес больше ничего не значит.
watch(sys, () => {
  const a = pointed.value
  if (routeId.value !== null && (!a || !inSys(a))) void router.replace('/assume')
})
// Открыли разобранное допущение: его строка лежит в свёрнутом списке, раскрываем.
// Следим за номером, а не за объектом: доска перечитывается часто, и список не должен раскрываться заново.
watch(
  () => (current.value && current.value.status !== 'open' ? current.value.id : null),
  (id) => {
    const a = id === null ? null : current.value
    if (a) oldOpen.value = { ...oldOpen.value, [a.system]: true }
  },
  { immediate: true },
)
// Отмеченного не осталось — форму переделки закрываем вместе с полосой.
watch(
  () => picked.value.length,
  (n) => {
    if (!n) redoOpen.value = false
  },
)

// ---------- отметки и отбор ----------
function toggle(id: number): void {
  if (checked.has(id)) checked.delete(id)
  else checked.add(id)
}
function toggleMany(ids: number[]): void {
  const all = ids.every((id) => checked.has(id))
  for (const id of ids) {
    if (all) checked.delete(id)
    else checked.add(id)
  }
}
function clearChecks(): void {
  checked.clear()
  redoOpen.value = false
}
function toggleFilter(system: string, section: string): void {
  const same = filter.value?.system === system && filter.value.section === section
  filter.value = same ? null : { system, section }
  clearChecks()
}

// ---------- плавная перестановка строк после разбора ----------
const sheet = ref<HTMLElement | null>(null)
const list = ref<HTMLElement | null>(null)
/** Последнее действие было с клавиатуры: тогда фокус ведём сами, а строки не анимируем. */
let kb = false
const EASE = 'cubic-bezier(.23,1,.32,1)'
const rowsOnScreen = (): HTMLElement[] => [...(list.value?.querySelectorAll<HTMLElement>('[data-flip]') ?? [])]

function rowTops(): Map<string, number> | null {
  if (kb || matchMedia('(prefers-reduced-motion:reduce)').matches) return null
  return new Map(rowsOnScreen().map((e) => [e.dataset.flip ?? '', e.getBoundingClientRect().top]))
}
async function playFlip(old: Map<string, number> | null): Promise<void> {
  await nextTick()
  if (!old) return
  for (const e of rowsOnScreen()) {
    const was = old.get(e.dataset.flip ?? '')
    const top = e.getBoundingClientRect().top
    if (was === undefined) {
      e.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: EASE })
    } else if (Math.abs(was - top) > 1) {
      e.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], { duration: 240, easing: EASE })
    }
  }
}

async function focusSoon(selector: string): Promise<void> {
  await nextTick()
  document.querySelector<HTMLElement>(selector)?.focus()
}

// ---------- разбор ----------
const busy = ref(false)
const locked = computed(() => offline.value || busy.value)

async function run(fn: () => Promise<void>): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await fn()
  } catch (e) {
    showToast((e as Error).message)
  } finally {
    busy.value = false
  }
}

/** У каждой системы свой запрос: задача на переделку и оркестратор у неё свои. */
function bySystem(items: BoardAssumption[]): Array<[system: string, group: BoardAssumption[]]> {
  const groups = new Map<string, BoardAssumption[]>()
  for (const a of items) groups.set(a.system, [...(groups.get(a.system) ?? []), a])
  return [...groups]
}

/** Последнее уведомление с «Отменить»: по нему узнаём, что отмена на экране уже устарела. */
let lastUndo: { ids: number[]; text: string } | null = null

/**
 * Общий конец разбора: снимаем отметки, закрываем карточку разобранного и даём отменить.
 * done — что сервер принял; error — почему не приняла одна из систем, если так вышло.
 */
async function settle(done: BoardAssumption[], text: string, error: string, tops: Map<string, number> | null): Promise<void> {
  if (!done.length) {
    if (error) showToast(error)
    return
  }
  // То, что не прошло, остаётся отмеченным: можно повторить.
  for (const a of done) checked.delete(a.id)
  redoOpen.value = false
  if (done.some((a) => a.id === routeId.value)) await router.replace('/assume')
  await playFlip(tops)
  if (kb) sheet.value?.querySelector<HTMLElement>('h1')?.focus()

  const say = error ? `${text} ${error}` : text
  // «Отменить» предлагаем, только пока сервер это разрешает: переделку — до доставки оркестратору.
  const ids = done.map((a) => a.id).filter((id) => assumption(id)?.undoable)
  if (!ids.length) {
    showToast(say)
    return
  }
  lastUndo = { ids, text: say }
  showToast(say, () => undoReview(ids))
}

const accept = (): Promise<void> =>
  run(async () => {
    const tops = rowTops()
    const done: BoardAssumption[] = []
    let error = ''
    for (const [system, group] of bySystem(picked.value)) {
      try {
        await reviewAssumptions(system, group.map((a) => a.id), 'ok')
        done.push(...group)
      } catch (e) {
        error = (e as Error).message
      }
    }
    await settle(done, `Приняли ${done.length} ${pl(done.length, 'допущение', 'допущения', 'допущений')}.`, error, tops)
  })

const sendRedo = (note: string): Promise<void> =>
  run(async () => {
    const tops = rowTops()
    const done: BoardAssumption[] = []
    const made: string[] = []
    let error = ''
    for (const [system, group] of bySystem(picked.value)) {
      try {
        const { task } = await reviewAssumptions(system, group.map((a) => a.id), 'redo', note || undefined)
        done.push(...group)
        if (task) made.push(task)
      } catch (e) {
        error = (e as Error).message
      }
    }
    const tasks = made.length ? `: ${made.length > 1 ? 'задачи' : 'задача'} ${made.join(' и ')}` : ''
    await settle(done, `Отправили на переделку ${done.length}${tasks}.`, error, tops)
  })

const undoReview = (ids: number[]): Promise<void> =>
  run(async () => {
    lastUndo = null
    const tops = rowTops()
    const items = ids.flatMap((id) => assumption(id) ?? [])
    let back = 0
    let error = ''
    for (const [system, group] of bySystem(items)) {
      try {
        await undoAssumptionReview(system, group.map((a) => a.id))
        back += group.length
      } catch (e) {
        error = (e as Error).message
      }
    }
    await playFlip(tops)
    if (back) showToast(error ? `Вернули в журнал: ${back}. ${error}` : `Вернули в журнал: ${back}.`)
    else if (error) showToast(error)
  })

function toggleRedo(): void {
  redoOpen.value = !redoOpen.value
  void focusSoon(redoOpen.value ? 'textarea[data-k=rd]' : '[data-k=rdo]')
}

// Кнопки карточки работают как пачка из одного допущения.
function acceptOne(a: BoardAssumption): void {
  checked.clear()
  checked.add(a.id)
  void accept()
}
function redoOne(a: BoardAssumption): void {
  checked.clear()
  checked.add(a.id)
  redoOpen.value = true
  void focusSoon('textarea[data-k=rd]')
}
const returnOne = (a: BoardAssumption): Promise<void> =>
  run(async () => {
    await undoAssumptionReview(a.system, [a.id])
    showToast(`${assumptionLabel(a)} снова не разобрано.`)
  })

// «Отменить» видно, пока сервер разрешает отмену. Сообщение о переделке дошло до оркестратора —
// убираем уведомление, если оно ещё наше.
watch(
  () => board.value?.assumptions,
  () => {
    if (!lastUndo) return
    if (!toast.value?.undo || toast.value.text !== lastUndo.text) {
      lastUndo = null
      return
    }
    if (lastUndo.ids.some((id) => assumption(id)?.undoable)) return
    hideToast()
    lastUndo = null
  },
)

provide(ASSUME_SCREEN, {
  current,
  filter,
  toggleFilter,
  isChecked: (id) => checked.has(id),
  toggle,
  toggleMany,
  oldOpen,
  locked,
  acceptOne,
  redoOne,
  returnOne: (a) => void returnOne(a),
})

// ---------- клавиатура ----------
function onKey(e: KeyboardEvent): void {
  kb = true
  const target = e.target
  if (!(target instanceof HTMLElement)) return
  // Открытое окно или выпадающий список разбирают клавиши сами.
  if (document.querySelector('dialog[open], .pop:not([hidden])') || target.closest('.selm')) return

  if (e.key === 'Escape') {
    if (!redoOpen.value) return
    redoOpen.value = false
    void focusSoon('[data-k=rdo]')
    return
  }

  if (target.matches('[data-nav]')) {
    // Стрелки сразу открывают соседнее допущение. Адрес заменяем: иначе «назад» пришлось бы жать по разу на строку.
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const links = [...(target.closest('[data-list]')?.querySelectorAll<HTMLElement>('[data-nav]') ?? [])]
      const next = links[links.indexOf(target) + (e.key === 'ArrowDown' ? 1 : -1)]
      const href = next?.getAttribute('href')
      if (!next || !href) return
      next.focus()
      void router.replace(href)
      return
    }
    // Пробел отмечает строку, на которой стоит фокус.
    if (e.key === ' ') {
      e.preventDefault()
      const a = assumption(Number(target.dataset.id))
      if (a && reviewable(a)) toggle(a.id)
      return
    }
  }

  if (target instanceof HTMLTextAreaElement && (e.metaKey || e.ctrlKey) && e.key === 'Enter') target.form?.requestSubmit()
}
const onPointer = (): void => {
  kb = false
}
// Нажатие Enter или пробела на кнопке приходит щелчком без координат.
const onClick = (e: MouseEvent): void => {
  kb = e.detail === 0
}

onMounted(() => {
  document.addEventListener('keydown', onKey)
  document.addEventListener('pointerdown', onPointer)
  document.addEventListener('click', onClick, true)
  // Пришли с другого экрана — фокус на заголовок, как в макете. При первом открытии страницы фокус не трогаем.
  if (window.history.state?.back) sheet.value?.querySelector<HTMLElement>('h1')?.focus()
  // Открыли по ссылке на допущение: его строка может быть ниже края экрана.
  list.value?.querySelector('.ar.cur')?.scrollIntoView({ block: 'nearest' })
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('pointerdown', onPointer)
  document.removeEventListener('click', onClick, true)
})
</script>

<template>
  <div class="cols asm">
    <main id="main" ref="sheet" class="sheet">
      <header class="fh">
        <div>
          <h1 tabindex="-1">Что команда решила сама</h1>
          <p>{{ open.length ? `Не разобрано ${open.length}. Эта работа уже сделана и никого не держит.` : 'Неразобранных нет.' }}</p>
        </div>
        <UiSelectBox v-if="people.length" v-model="whose" label="Чьи" :options="whoseOptions" />
        <ul class="lg">
          <li>Если не подтвердится:</li>
          <li v-for="d in DEPTHS" :key="d"><AssumeDepth :depth="d" />{{ TOUCH_DEPTH[d].short }} раздел</li>
        </ul>
      </header>

      <div ref="list" data-list>
        <AssumeTable v-for="s in systems" :key="s.id" :system="s" :rows="rowsOf(s.id)" />
        <p v-if="!systems.length" class="nil">{{ emptyText }}</p>
      </div>

      <AssumeBar
        :picked="picked"
        :any-open="open.length > 0"
        :redo="redoOpen"
        :locked="locked"
        @accept="accept"
        @toggle-redo="toggleRedo"
        @clear="clearChecks"
        @send="sendRedo"
      />
    </main>

    <aside class="pane side">
      <AssumeDetail v-if="current" :assumption="current" />
      <AssumeGuide v-else :open="open" />
    </aside>
  </div>
</template>
