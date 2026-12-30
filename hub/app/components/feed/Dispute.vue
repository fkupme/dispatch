<script lang="ts">
import type { BoardDecision, BoardMessage, BoardThread } from '#shared/board'
import { messageGist } from '~/components/ui/MessageItem.vue'
import { dayMonth, hm, when } from '~/utils/format'

/**
 * Чем кончился спор, одной строкой без точки в конце. Победителя не называем.
 * Итог — выжимка сообщения, которым спор закрыли, а если его закрыл выбор владельца, то «Вы выбрали…».
 * Пока итога нет, спор не решён; decisions нужны, чтобы узнать, не ждёт ли он владельца.
 */
export function disputeOutcome(thread: BoardThread, now: string, decisions: BoardDecision[]): string {
  const d = thread.dispute
  if (!d) return ''
  const here = decisions.filter((x) => x.system === thread.system)
  if (d.ended === null) {
    const waitsOwner = here.some((x) => x.thread === thread.id && x.status === 'open' && x.kind !== 'temp')
    return waitsOwner ? 'Не решён, вопрос у вас' : 'Не решён'
  }
  const end = thread.messages.find((m) => m.id === d.ended)
  if (!end) return 'Решён'
  const today = when(end.at, now) === hm(end.at)
  const at = today ? `в ${hm(end.at)}` : `${dayMonth(end.at)} в ${hm(end.at)}`
  // Ответ владельца хаб записывает в ветку служебной фразой с ключом решения. Вместо неё называем вариант.
  // У карточки «да» вариантов нет, для неё остаётся сама фраза.
  const picked =
    end.from === 'you'
      ? here.find((x) => x.status === 'approved' && x.kind !== 'yes' && x.chosen && end.refs.includes(x.key))
      : undefined
  return `Решён ${at}. ${picked ? `Вы выбрали «${picked.chosen}»` : messageGist(end).replace(/\.$/, '')}`
}

/**
 * Последнее слово стороны в споре: её последнее сообщение другой стороне.
 * Считаем от сообщения, с которым сторона вошла в спор, и до итога: написанное после итога
 * или другому адресату к спору не относится.
 */
function lastWord(thread: BoardThread, first: BoardMessage, other: string | null | undefined): BoardMessage {
  if (!other) return first
  const to: string = other
  const end = thread.dispute?.ended ?? null
  const said = thread.messages.filter(
    (m) => m.from === first.from && !m.cancelled && m.id > first.id && (end === null || m.id < end) && m.to.includes(to),
  )
  return said.at(-1) ?? first
}
</script>

<script setup lang="ts">
// Спор: две позиции рядом и строка, чем кончился. Слева тот, кто возразил, справа тот, кому возразили.
// Позиции — выжимки последних сообщений сторон друг другу.
const props = defineProps<{ thread: BoardThread }>()
const { board, name } = useBoard()

const find = (id: number | null) => (id === null ? undefined : props.thread.messages.find((m) => m.id === id))
const objection = computed(() => find(props.thread.dispute?.objection ?? null))
const against = computed(() => find(props.thread.dispute?.against ?? null))
const over = computed(() => props.thread.dispute?.ended != null)

const sides = computed<[BoardMessage, BoardMessage | undefined] | null>(() => {
  const a = objection.value
  const b = against.value
  if (!a) return null
  return [lastWord(props.thread, a, b?.from), b && lastWord(props.thread, b, a.from)]
})

const outcome = computed(() => disputeOutcome(props.thread, board.value?.now ?? props.thread.lastAt, board.value?.decisions ?? []))
</script>

<template>
  <section v-if="sides" class="dis" :class="{ over }" aria-label="Спор">
    <div class="pos">
      <span><UiFace :who="sides[0].from" /><b>{{ name(sides[0].from) }}</b></span>
      <p>{{ messageGist(sides[0]) }}</p>
    </div>
    <div class="vs"><UiIc name="no" /><span>{{ over ? 'спор окончен' : 'спор' }}</span></div>
    <!-- Пустая позиция держит сетку, если хаб не знает, на что возразили. -->
    <div class="pos">
      <template v-if="sides[1]">
        <span><UiFace :who="sides[1].from" /><b>{{ name(sides[1].from) }}</b></span>
        <p>{{ messageGist(sides[1]) }}</p>
      </template>
    </div>
    <p class="dend">{{ outcome }}{{ /[.!?…]$/.test(outcome) ? '' : '.' }}</p>
  </section>
</template>
