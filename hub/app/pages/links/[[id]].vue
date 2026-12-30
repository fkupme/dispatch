<script setup lang="ts">
import { isShown, stands, stateAt } from '~/components/links/-model'
import { provideLinks } from '~/components/links/-useLinks'
import { pl } from '~/utils/format'

// Экран «Связи»: живая карта команды. Экран для наблюдения, решения принимают на других экранах.
// Повторяет vLinks из принятого макета (docs/design/mockup.js).

// Одна страница на всех агентов: при выборе узла сцена не собирается заново.
definePageMeta({ key: 'links' })

const { agents, nodes, moment, flat, motion, moving, turned, resetView, selected, clearSelection } = provideLinks()

/** Строка под заголовком. Временных помощников не считаем: они приходят и уходят. */
const summary = computed(() => {
  const states = nodes.value
    .filter((a) => a.kind !== 'sub' && isShown(a, moment.value))
    .map((a) => stateAt(a, moment.value)?.kind ?? 'idle')
  const all = states.length
  const work = states.filter((k) => k === 'work').length
  const still = states.filter(stands).length
  return `${all} ${pl(all, 'агент', 'агента', 'агентов')}, ${work} ${pl(work, 'работает', 'работают', 'работают')}, ${still} ${pl(still, 'стоит', 'стоят', 'стоят')}`
})

const VIEWS = [
  [false, 'В объёме'],
  [true, 'Сверху'],
] as const
const views = ref<HTMLElement | null>(null)
function backToHome(): void {
  resetView()
  // Кнопка исчезла: фокус не должен пропасть.
  views.value?.querySelector('button')?.focus()
}

/** Esc снимает выбор, если не открыто ничего поверх экрана. */
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && !e.defaultPrevented && selected.value && !document.querySelector('.pop:not([hidden]), dialog[open]')) void clearSelection()
}

// При смене агента карточка показывается с начала.
const side = ref<HTMLElement | null>(null)
watch(
  () => selected.value?.id,
  () => {
    if (side.value) side.value.scrollTop = 0
  },
  { flush: 'post' },
)

const page = ref<HTMLElement | null>(null)
onMounted(() => {
  document.addEventListener('keydown', onKey)
  // На экран перешли из другого раздела: читать начинают с заголовка.
  const active = document.activeElement
  if (active && active !== document.body && !page.value?.contains(active)) page.value?.querySelector<HTMLElement>('h1')?.focus()
})
onBeforeUnmount(() => document.removeEventListener('keydown', onKey))
</script>

<template>
  <div v-if="agents.length" ref="page" class="cols lk3">
    <main id="main" class="stage" :class="{ flat }">
      <header class="fh">
        <div>
          <h1 tabindex="-1">Как живёт команда</h1>
          <p id="lsum">{{ summary }}</p>
        </div>
        <div class="lb">
          <div ref="views" class="seg" role="group" aria-label="Вид">
            <button v-for="[value, title] in VIEWS" :key="title" type="button" :aria-pressed="flat === value" @click="flat = value">{{ title }}</button>
          </div>
          <button class="bt" type="button" :aria-pressed="moving" @click="motion = !moving">
            {{ moving ? 'Остановить движение' : 'Включить движение' }}
          </button>
          <button v-if="turned" class="bt" type="button" @click="backToHome">Вернуть вид</button>
        </div>
      </header>
      <LinksMap />
      <LinksTimeline />
    </main>
    <aside ref="side" class="pane side" aria-label="Подробности">
      <LinksCard v-if="selected" :key="selected.id" :agent="selected" />
      <LinksOverview v-else />
    </aside>
  </div>
  <!-- Пустое состояние из макета: в системе ещё никто не назвался. -->
  <div v-else ref="page" class="cols one">
    <main id="main" class="sheet">
      <div class="dc none">
        <h1 tabindex="-1">На связи никого</h1>
        <p class="ctx">Карта соберётся сама, когда первый оркестратор назовёт себя хабу.</p>
      </div>
    </main>
  </div>
</template>
