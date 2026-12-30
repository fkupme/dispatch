<script setup lang="ts">
import type { BoardDecision } from '#shared/board'
import { dur, minutesBetween, pl, when } from '~/utils/format'
import { firstWord, isAction, isHard, reducedMotion, uid, useDecide, wordsOf, yesText } from './-useDecide'

// Очередь решений из трёх частей и два хвоста: что вернули команде и что уже решено.
// Внизу ссылка на журнал допущений: то, что команда решила сама и что владелец ещё не разобрал.
const { board, sys, offline, name, inSys } = useBoard()
const { now, groups, queue, soft, current, sure, busy, kb, pathOf, orchName, applied, resultText, yes, keep, allYes, allKeep } = useDecide()

/** Неразобранные допущения. Те, что ждут «да», сюда не входят: они стоят в очереди карточками. */
const journal = computed(() => (board.value?.assumptions ?? []).filter((a) => inSys(a) && a.status === 'open' && a.level !== 'approve').length)
const empty = computed(() => !queue.value.length && !groups.value.back.length && !groups.value.done.length && !journal.value)
const locked = computed(() => offline.value || busy.value)

const openId = computed(() => (current.value ? uid(current.value) : null))
/** Общее для строк всех разделов: адрес карточки и отметка, что она открыта. */
const row = (d: BoardDecision) => ({ decision: d, to: pathOf(d), open: openId.value === uid(d) })

const waited = (d: BoardDecision): string => dur(minutesBetween(d.at, now.value))

/** Решённое ещё в пути или под вопросом: у строки часы вместо галочки. */
const pending = (d: BoardDecision): boolean => d.cancel === 'sent' || d.rollback === 'sent' || d.handoff === 'pending'
const doneNote = (d: BoardDecision): string => {
  if (d.cancel === 'sent') return 'отмена отправлена'
  if (d.rollback === 'done') return 'откатили'
  if (d.rollback === 'sent') return 'откат отправлен'
  if (d.handoff === 'pending') return 'ответ в пути'
  // У подтверждённого допущения ступени «сделано» нет: строка говорит, чем ответили.
  if (d.handoff === 'executed' && d.assumption === null) return wordsOf(d).done.toLowerCase()
  return isAction(d) ? `${orchName(d)} ${wordsOf(d).doing}` : resultText(d)
}

// Перестановка строк после ответа: новые проявляются, сдвинутые доезжают на место.
// Смена системы — не перестановка, её не анимируем. С клавиатуры и в режиме без движения анимации нет.
const root = ref<HTMLElement | null>(null)
let tops: Map<string, number> | null = null
let filtered = false
watch(sys, () => (filtered = true), { flush: 'sync' })

const rowsOf = (): HTMLElement[] => [...(root.value?.querySelectorAll<HTMLElement>('[data-flip]') ?? [])]
onBeforeUpdate(() => {
  tops = filtered || kb.value || reducedMotion() ? null : new Map(rowsOf().map((e) => [e.dataset.flip ?? '', e.getBoundingClientRect().top]))
})
onUpdated(() => {
  filtered = false
  if (!tops) return
  const easing = 'cubic-bezier(.23,1,.32,1)'
  for (const e of rowsOf()) {
    const was = tops.get(e.dataset.flip ?? '')
    const top = e.getBoundingClientRect().top
    if (was === undefined) {
      e.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing })
    } else if (Math.abs(was - top) > 1) {
      e.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], { duration: 240, easing })
    }
  }
  tops = null
})
</script>

<template>
  <div ref="root" class="ql pane" data-list aria-label="Что требует решения">
    <section v-if="groups.ask.length" class="qg">
      <header><h3>Нужен ваш выбор</h3><span>{{ groups.ask.length }}</span></header>
      <DecideQueueItem v-for="d in groups.ask" :key="uid(d)" v-bind="row(d)" variant="ask">
        <span>ждёт {{ waited(d) }}</span>
        <span v-if="d.frees.length > 1" class="nt">держит {{ d.frees.length }} {{ pl(d.frees.length, 'задачу', 'задачи', 'задач') }}</span>
      </DecideQueueItem>
    </section>

    <section v-if="groups.yes.length" class="qg">
      <header>
        <h3>Достаточно «да»</h3><span>{{ groups.yes.length }}</span>
        <button v-if="soft.length > 1" class="lk" type="button" data-k="allyes" :disabled="locked" @click="allYes">Да на {{ soft.length }} обратимых</button>
      </header>
      <DecideQueueItem v-for="d in groups.yes" :key="uid(d)" v-bind="row(d)" variant="yes">
        <template v-if="d.assumption !== null"><span class="youl">ждёт {{ waited(d) }}</span><span>допущение</span></template>
        <span v-else-if="d.undoNote" :class="{ hardt: d.irreversible }">{{ d.undoNote }}</span>
        <template #action>
          <button class="bt" :class="isHard(d) ? 'hard' : 'yes'" type="button" :data-k="`y-${uid(d)}`" :disabled="locked" @click="yes(d)">
            {{ sure === uid(d) ? 'Точно?' : firstWord(yesText(d)) }}
          </button>
        </template>
      </DecideQueueItem>
    </section>

    <section v-if="groups.temp.length" class="qg">
      <header>
        <h3>Решили без вас</h3><span>{{ groups.temp.length }}</span>
        <button v-if="groups.temp.length > 1" class="lk" type="button" data-k="allkeep" :disabled="locked" @click="allKeep">Оставить всё</button>
      </header>
      <DecideQueueItem v-for="d in groups.temp" :key="uid(d)" v-bind="row(d)" variant="temp">
        <span>{{ name(d.from) }}, {{ when(d.at, now) }}</span>
        <template #action>
          <button class="bt" type="button" :data-k="`kp-${uid(d)}`" :disabled="locked || !applied(d)" @click="keep(d)">Оставить</button>
        </template>
      </DecideQueueItem>
    </section>

    <section v-if="groups.back.length" class="qg">
      <header><h3>Вернули, уточняют</h3><span>{{ groups.back.length }}</span></header>
      <DecideQueueItem v-for="d in groups.back" :key="uid(d)" v-bind="row(d)" variant="back">
        <span>{{ d.assumption !== null ? `${name(d.from)} сделает иначе` : `ответит ${orchName(d)}` }}</span>
      </DecideQueueItem>
    </section>

    <section v-if="groups.done.length" class="qg">
      <header><h3>Решено сейчас</h3><span>{{ groups.done.length }}</span></header>
      <DecideQueueItem v-for="d in groups.done" :key="uid(d)" v-bind="row(d)" variant="done">
        <template #icon><UiIc :name="pending(d) ? 'wait' : 'ok'" /></template>
        <span>{{ doneNote(d) }}</span>
      </DecideQueueItem>
    </section>

    <NuxtLink v-if="journal" class="qa" to="/assume"><UiIc name="assume" /><span>Допущения команды</span><b class="n">{{ journal }}</b></NuxtLink>

    <p v-if="empty" class="nil">Очередь пуста.</p>
  </div>
</template>
