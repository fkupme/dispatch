<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import type { BoardEvent } from '#shared/board'
import { dur, hm, minutesBetween, when } from '~/utils/format'
import type { IconName } from '~/utils/icons'
import { EVENT_ICON, useDecide } from './-useDecide'

// Окно «Что я пропустил?»: что случилось с последнего просмотра, разложено по смыслу. Каждый раздел со счётом.
// Всё собрано из данных, общей выжимки модели здесь нет: счёт говорит то же и не ошибается.
const open = defineModel<boolean>('open', { required: true })
const { board, sys, offline, inSys, systemShort, waitingForOwner, markSeen } = useBoard()
const { showToast } = useUi()
const { now, since, pathOf, eventPath } = useDecide()
const route = useRoute()

interface Item {
  id: string
  /** null — строка не про один момент: у допущений это счёт за всё время отсутствия. */
  at: string | null
  /** Вид события для цвета значка, у допущений цвета нет. */
  kind: BoardEvent['kind'] | null
  icon: IconName
  text: string
  system: string | null
  to: RouteLocationRaw
}
interface Group {
  title: string
  items: Item[]
  /** Сколько в разделе на самом деле, если строка одна на всех. */
  count?: number
}

const waiting = computed(() => waitingForOwner(sys.value))
/** Владелец только что отметил всё просмотренным: отмечать повторно нечего. */
const justSeen = computed(() => Boolean(board.value?.seenAt) && minutesBetween(board.value?.seenAt, now.value) < 1)

/** Новые допущения, которые команда сделала сама. Те, что ждут «да», уже стоят в разделе «Ждёт вас». */
const assumed = computed(() =>
  (board.value?.assumptions ?? []).filter(
    (a) => inSys(a) && a.status === 'open' && a.level !== 'approve' && Date.parse(a.at) >= Date.parse(since.value),
  ),
)

const groups = computed<Group[]>(() => {
  const events = (board.value?.events ?? []).filter(inSys)
  const of = (...kinds: Array<BoardEvent['kind']>): Item[] =>
    events
      .filter((e) => kinds.includes(e.kind))
      .map((e): Item => ({ id: `e${e.id}`, at: e.at, kind: e.kind, icon: EVENT_ICON[e.kind], text: e.text, system: e.system, to: eventPath(e) }))
  const asked: Item[] = [...waiting.value]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((d): Item => ({ id: `d${d.system}/${d.key}`, at: d.at, kind: 'you', icon: EVENT_ICON.you, text: d.short, system: d.system, to: pathOf(d) }))

  // Допущения не перечисляем: одна строка со счётом по ступеням и ссылка на журнал.
  const informed = assumed.value.filter((a) => a.level === 'inform').length
  const recorded = assumed.value.length - informed
  const text = [informed ? `${informed} сообщили вам` : '', recorded ? `${recorded} записали в журнал` : ''].filter(Boolean).join(', ')
  const journal: Item[] = assumed.value.length ? [{ id: 'assume', at: null, kind: null, icon: 'assume', text, system: null, to: '/assume' }] : []

  const all: Group[] = [
    { title: 'Ждёт вас', items: asked },
    { title: 'Встало или упало', items: of('fail', 'stop') },
    { title: 'Готово', items: of('done') },
    { title: 'Спорили', items: of('talk') },
    { title: 'Решили без вас', items: of('auto') },
    { title: 'Допущения', items: journal, count: assumed.value.length },
  ]
  return all.filter((g) => g.items.length)
})

const box = ref<HTMLDialogElement | null>(null)
watch(open, (value) => {
  const el = box.value
  if (!el || el.open === value) return
  if (value) el.showModal()
  else el.close()
})
// Переход по ссылке из окна закрывает его, как в макете.
watch(
  () => route.fullPath,
  () => (open.value = false),
)

async function seen(): Promise<void> {
  try {
    await markSeen()
    open.value = false
  } catch (e) {
    showToast((e as Error).message)
  }
}

async function toDecisions(): Promise<void> {
  open.value = false
  await navigateTo('/decide')
}

/** Щелчок по затемнению вокруг окна закрывает его. */
function onBackdrop(e: MouseEvent): void {
  if (e.target === box.value) open.value = false
}
</script>

<template>
  <dialog id="miss" ref="box" aria-labelledby="mt" @close="open = false" @click="onBackdrop">
    <header>
      <h2 id="mt">Что я пропустил?</h2>
      <p>{{ justSeen ? 'Вы смотрели только что' : `С ${when(since, now)} до ${hm(now)}, ${dur(minutesBetween(since, now))}` }}</p>
      <button class="ib" type="button" aria-label="Закрыть" @click="open = false"><UiIc name="x" /></button>
    </header>
    <div class="mb">
      <p v-if="!groups.length" class="nil">Ничего не случилось: новых вопросов, готовых задач и споров нет.</p>
      <section v-for="g in groups" :key="g.title">
        <h3>{{ g.title }}<span>{{ g.count ?? g.items.length }}</span></h3>
        <ul>
          <li v-for="x in g.items" :key="x.id">
            <NuxtLink :to="x.to" @click="open = false">
              <!-- У строки без времени отметка остаётся пустой: она держит колонки. -->
              <time v-if="x.at" :datetime="x.at" :title="when(x.at, now)">{{ hm(x.at) }}</time>
              <time v-else />
              <span class="ev" :class="x.kind ? `e-${x.kind}` : undefined"><UiIc :name="x.icon" /></span>
              <span>{{ x.text }}</span>
              <small v-if="sys === 'all' && x.system">{{ systemShort(x.system) }}</small>
            </NuxtLink>
          </li>
        </ul>
      </section>
    </div>
    <footer>
      <button v-if="waiting.length" class="bt big you" type="button" @click="toDecisions">К решениям, {{ waiting.length }}</button>
      <button v-if="groups.length && !justSeen" class="bt big gh" type="button" :disabled="offline" @click="seen">Всё видно, отметить просмотренным</button>
      <button v-else class="bt big" type="button" @click="open = false">Закрыть</button>
    </footer>
  </dialog>
</template>
