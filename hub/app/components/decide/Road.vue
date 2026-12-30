<script setup lang="ts">
import type { BoardDecision } from '#shared/board'
import { capital, isAction, useDecide, wordsOf } from './-useDecide'

// Путь ответа владельца: в пути, получено, сделано. От ступени зависит, что значит «отменить».
// Ступень, судьбу отмены и судьбу отката сообщает сервер, слова действия («вливает», «Влито») — устав системы.
const props = defineProps<{ decision: BoardDecision }>()
const { offline } = useBoard()
const { busy, orchName, applied, resultText, cancel, roll } = useDecide()

const d = computed(() => props.decision)
const orch = computed(() => orchName(d.value))
/** «Да» на действие: команда что-то делает руками, поэтому есть третья ступень и откат. */
const acts = computed(() => isAction(d.value))
const words = computed(() => wordsOf(d.value))
const executed = computed(() => d.value.handoff === 'executed')
const locked = computed(() => offline.value || busy.value)

const steps = computed(() => {
  const list: Array<[BoardDecision['handoff'], string]> = [
    ['pending', 'Вы ответили'],
    ['delivered', `${orch.value}: получено`],
  ]
  // Третья ступень есть у «да» на действие. У выбора варианта она появляется, только если оркестратор отметил решение
  // выполненным. У допущения её нет никогда: подтверждение ничего не запускает.
  if (acts.value || (executed.value && d.value.kind !== 'yes')) list.push(['executed', words.value.done])
  return list
})
/** Отмеченная ступень. Выполненное без своей ступени стоит на последней. */
const at = computed(() => {
  const i = steps.value.findIndex((s) => s[0] === d.value.handoff)
  return i < 0 && executed.value ? steps.value.length - 1 : i
})

/** Что утверждённый вариант значит для команды: его название, а у переигранного — цена переделки. */
const after = computed(() => {
  const option = d.value.options.find((o) => o.id === d.value.chosen)
  if (!option || d.value.kind === 'yes') return ''
  if (d.value.kind === 'ask') return `${option.title}.`
  return d.value.chosen !== applied(d.value) && option.cost ? `Переделка: ${option.cost}.` : ''
})

/** Откатить можно только выполненное обратимое действие. */
const canRoll = computed(() => acts.value && executed.value && !d.value.irreversible)

const say = computed<[string, string]>(() => {
  const x = d.value
  if (x.cancel === 'sent') return ['Отмена отправлена, действие могло начаться', `${orch.value} ответит, удалось ли остановить.`]
  // Откат смотрим раньше исхода отмены: «не успели остановить» остаётся в данных и после отката.
  if (x.rollback === 'done') return ['Откатили', 'Прошлое состояние вернулось.']
  if (x.rollback === 'sent') return ['Откат отправлен', `${orch.value} сообщит, когда вернёт прошлое состояние.`]
  if (x.cancel === 'too-late') {
    if (canRoll.value) return ['Остановить не успели', `${words.value.done}. Теперь можно только откатить.`]
    // В макете не успевают остановить только обратимое действие. Про остальное говорим то же, что на последней ступени.
    return ['Остановить не успели', acts.value ? `${words.value.done}. Вернуть нельзя.` : 'Отменять уже нечего.']
  }
  if (executed.value) {
    if (!acts.value) return [x.kind === 'yes' ? resultText(x) : words.value.done, 'Отменять уже нечего.']
    return [words.value.done, x.irreversible ? 'Вернуть нельзя.' : `Отменять уже нечего.${x.undoNote ? ` ${capital(x.undoNote)}.` : ''}`]
  }
  if (x.handoff === 'delivered') {
    return [
      resultText(x),
      acts.value
        ? `${orch.value} ${words.value.doing}. Отмена уйдёт срочным сообщением, но может не успеть.`
        : `Ответ доставлен, команда работает. ${after.value}`.trim(),
    ]
  }
  return [resultText(x), `Ответ ещё в пути. Отмена будет полной: ${orch.value} его не увидит.`]
})

/** Часы вместо галочки: исход ещё неизвестен. После «Откатили» снова галочка. */
const waiting = computed(
  () => d.value.cancel === 'sent' || d.value.rollback === 'sent' || d.value.handoff === 'pending' || d.value.handoff === 'none',
)
const button = computed<'roll' | 'cancel' | null>(() => {
  if (d.value.cancel === 'sent' || d.value.rollback) return null
  if (executed.value) return canRoll.value ? 'roll' : null
  return 'cancel'
})
</script>

<template>
  <div class="solved" :class="{ bk: waiting }">
    <UiIc :name="waiting ? 'wait' : 'ok'" />
    <div>
      <b>{{ say[0] }}</b>
      <p>{{ say[1] }}</p>
    </div>
    <button v-if="button === 'roll'" class="bt" type="button" data-k="rl" :disabled="locked" @click="roll(d)"><UiIc name="undo" />Откатить</button>
    <button v-else-if="button === 'cancel'" class="bt" type="button" data-k="cx" :disabled="locked" @click="cancel([d])">
      <UiIc name="undo" />{{ d.handoff === 'delivered' ? 'Попросить отменить' : 'Отменить' }}
    </button>
  </div>
  <ol class="rd" aria-label="Путь ответа">
    <li v-for="(s, i) in steps" :key="s[0]" :class="{ ps: i < at, cur: i === at }">{{ s[1] }}</li>
  </ol>
</template>
