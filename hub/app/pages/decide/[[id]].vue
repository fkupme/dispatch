<script setup lang="ts">
import { uid, useDecide } from '~/components/decide/-useDecide'

// Главный экран «Требует решения»: сверху обстановка по системам, слева очередь решений,
// в середине карточка, справа — откуда взялся вопрос. Разметка повторяет функцию vDecide принятого макета.

// Одна страница на все решения: при переходе между карточками очередь, её прокрутка и фокус остаются на месте.
definePageMeta({ key: 'decide' })

const { sys, inSys, setSystem } = useBoard()
const { current, routeDecision, backFor, sure, kb, watchHandoff } = useDecide()
const route = useRoute()
const router = useRouter()

const missOpen = ref(false)
const sheet = ref<HTMLElement | null>(null)
const side = ref<HTMLElement | null>(null)

// Уже 1240 точек правая колонка уходит под карточку. Ветку рисуем один раз, там, где она видна.
const narrow = ref(false)
let media: MediaQueryList | null = null
const onMedia = (): void => {
  narrow.value = Boolean(media?.matches)
}

// Открыли решение другой системы — переключаемся на неё. Незаконченные «точно?» и возврат остаются на прежней карточке.
watch(
  () => route.fullPath,
  () => {
    backFor.value = null
    sure.value = null
    const d = routeDecision.value
    if (d && sys.value !== 'all' && d.system !== sys.value) setSystem(d.system)
  },
  { immediate: true },
)
// Сменили систему, а решение из адреса в неё не входит: адрес больше ничего не значит.
watch(sys, () => {
  const d = routeDecision.value
  if (route.params.id && (!d || !inSys(d))) void router.replace('/decide')
})

// Новая карточка читается сверху.
watch(
  () => (current.value ? uid(current.value) : ''),
  async () => {
    await nextTick()
    if (sheet.value) sheet.value.scrollTop = 0
    if (side.value) side.value.scrollTop = 0
  },
)

watchHandoff()

// ---------- клавиатура ----------
function onKey(e: KeyboardEvent): void {
  kb.value = true
  const target = e.target
  if (!(target instanceof HTMLElement)) return
  // Открытое окно или выпадающий список разбирают клавиши сами.
  if (document.querySelector('dialog[open], .pop:not([hidden])') || target.closest('.selm')) return

  if (e.key === 'Escape') {
    if (!backFor.value) return
    backFor.value = null
    void nextTick(() => document.querySelector<HTMLElement>('[data-k=bk]')?.focus())
    return
  }

  // Стрелки в очереди сразу открывают соседнее решение.
  if (target.matches('[data-nav]') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault()
    const links = [...(target.closest('[data-list]')?.querySelectorAll<HTMLElement>('[data-nav]') ?? [])]
    const next = links[links.indexOf(target) + (e.key === 'ArrowDown' ? 1 : -1)]
    const href = next?.getAttribute('href')
    if (!next || !href) return
    next.focus()
    void router.replace(href)
    return
  }

  // Ctrl или ⌘ с Enter нажимает главную кнопку карточки: «Утвердить» у выбора, «Подтвердить» у допущения.
  // У «да» на действие такой кнопки нет: действие разрешают только явным нажатием.
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    if (target instanceof HTMLTextAreaElement) target.form?.requestSubmit()
    else document.querySelector<HTMLButtonElement>('[data-k=ap]')?.click()
  }
}
const onPointer = (): void => {
  kb.value = false
}
// Нажатие Enter или пробела на кнопке приходит щелчком без координат.
const onClick = (e: MouseEvent): void => {
  kb.value = e.detail === 0
}

onMounted(() => {
  media = matchMedia('(max-width:1240px)')
  media.addEventListener('change', onMedia)
  onMedia()
  document.addEventListener('keydown', onKey)
  document.addEventListener('pointerdown', onPointer)
  document.addEventListener('click', onClick, true)
  // Пришли с другого экрана — фокус на заголовок, как в макете. При первом открытии страницы фокус не трогаем.
  if (window.history.state?.back) sheet.value?.querySelector<HTMLElement>('h1')?.focus()
})
onBeforeUnmount(() => {
  media?.removeEventListener('change', onMedia)
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('pointerdown', onPointer)
  document.removeEventListener('click', onClick, true)
})
</script>

<template>
  <DecideStrip @miss="missOpen = true" />
  <div class="cols dec">
    <DecideQueue />
    <main id="main" ref="sheet" class="sheet">
      <DecideCard v-if="current" :key="uid(current)" :decision="current" />
      <DecideEmpty v-else />
      <div v-if="current && narrow" class="under dc"><DecideSource :decision="current" /></div>
    </main>
    <aside ref="side" class="pane side">
      <template v-if="!narrow">
        <DecideSource v-if="current" :decision="current" />
        <!-- Решать нечего: справа то же, что в ленте, — список споров и памятка, как читать сообщения. -->
        <FeedLegend v-else />
      </template>
    </aside>
  </div>
  <DecideMissed v-model:open="missOpen" />
</template>
