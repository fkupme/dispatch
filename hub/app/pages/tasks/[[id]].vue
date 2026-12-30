<script setup lang="ts">
import { TASK_ORDER } from '~/utils/format'

// Экран «Задачи»: слева список по состояниям, справа карточка выбранной задачи.

// Ключ страницы постоянный. Иначе Nuxt пересоздаёт страницу при каждой смене задачи в адресе,
// и теряются фильтр, фокус в списке и раскрытые доказательства.
definePageMeta({ key: 'tasks' })

const { board, sys, inSys, setSystem } = useBoard()
const route = useRoute()

const first = (v: unknown): string | null => {
  const x = Array.isArray(v) ? v[0] : v
  return typeof x === 'string' && x ? x : null
}
const routeKey = computed(() => first(route.params.id))
const routeSystem = computed(() => first(route.query.s))

/**
 * Задача из адреса. В режиме «Все системы» ключи разных систем могут совпасть,
 * поэтому сначала верим системе из адреса (?s=), потом выбранной системе, и только потом ищем где угодно.
 */
const pointed = computed(() => {
  const key = routeKey.value
  if (!key) return undefined
  const same = (board.value?.tasks ?? []).filter((t) => t.key === key)
  return same.find((t) => t.system === routeSystem.value) ?? same.find(inSys) ?? same[0]
})

// ---------- фильтр «Чьи задачи» ----------
/** 'all' — все, 'none' — ничьи, иначе идентификатор агента. */
const whose = ref('all')
const people = computed<Array<[string, string]>>(() => [
  ['all', 'все'],
  ['none', 'ничьи'],
  ...(board.value?.agents ?? []).filter((a) => inSys(a) && a.kind !== 'sub').map((a): [string, string] => [a.id, a.name]),
])
const mine = (owner: string | null): boolean => whose.value === 'all' || (whose.value === 'none' ? !owner : owner === whose.value)

const shown = computed(() => {
  const all = (board.value?.tasks ?? []).filter((t) => inSys(t) && mine(t.owner))
  return TASK_ORDER.flatMap((s) => all.filter((t) => t.status === s))
})
/** Открытая задача: та, что в адресе, а если её нет в списке — первая сверху. */
const current = computed(() => (pointed.value && shown.value.includes(pointed.value) ? pointed.value : shown.value[0]) ?? null)

/** Есть ли в выбранной системе хоть одна задача: от этого зависит, что сказать на пустом экране. */
const anyTasks = computed(() => (board.value?.tasks ?? []).some(inSys))
const emptyText = computed(() =>
  !anyTasks.value ? 'Задач ещё нет.' : whose.value === 'none' ? 'Ничьих задач нет.' : 'У этого агента нет задач.',
)

// Агенты у каждой системы свои: при смене системы прежний выбор теряет смысл.
watch(sys, () => (whose.value = 'all'))
// Выбранный агент пропал с доски: фильтр по нему показал бы пустой список без объяснения.
watch(people, (options) => {
  if (!options.some(([id]) => id === whose.value)) whose.value = 'all'
})

// Перешли по ссылке на задачу, которую сейчас не видно: показываем её, а не первую в списке.
// Следим только за адресом: если владелец сам сменил систему или фильтр, обратно их не возвращаем.
watch(
  [routeKey, routeSystem],
  () => {
    const t = pointed.value
    if (!t) return
    if (sys.value !== 'all' && t.system !== sys.value) setSystem(t.system)
    if (!mine(t.owner)) whose.value = 'all'
  },
  { immediate: true },
)

// ---------- карточка ----------
const sheet = ref<HTMLElement | null>(null)
// Новая задача открывается с начала, а не с того места, до которого прокрутили прошлую.
watch(current, (now, before) => {
  if (now?.key !== before?.key || now?.system !== before?.system) sheet.value?.scrollTo({ top: 0 })
})

// Пришли с другого экрана — фокус на заголовок, как в макете. При первом открытии страницы фокус не трогаем.
onMounted(() => {
  if (window.history.state?.back) sheet.value?.querySelector<HTMLElement>('h1')?.focus()
})
</script>

<template>
  <div class="cols tsk">
    <div class="pane tkl">
      <div class="flt"><UiSelectBox v-model="whose" label="Чьи задачи" :options="people" /></div>
      <TasksList :tasks="shown" :current="current" :empty-text="emptyText" />
    </div>
    <main id="main" ref="sheet" class="sheet">
      <TasksCard v-if="current" :task="current" />
      <div v-else class="dc none">
        <h1 tabindex="-1">{{ anyTasks ? 'По этому отбору задач нет' : 'Задач ещё нет' }}</h1>
        <p class="ctx">{{ anyTasks ? 'Выберите другого агента или всех.' : 'Оркестратор заведёт их, когда разберёт вашу первую просьбу.' }}</p>
      </div>
    </main>
  </div>
</template>
