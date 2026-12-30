<script setup lang="ts">
import type { BoardAssumption, BoardTask } from '#shared/board'
import { TOUCH_DEPTH } from '~/utils/format'

// Допущения задачи: что агент решил сам, пока её делал, и что из этого вернулось в неё на переделку.
// Каждая строка ведёт в журнал допущений.
const props = defineProps<{ task: BoardTask }>()
const { board } = useBoard()

/** Чем выше ступень, тем раньше в списке: сначала то, что ждёт «да» владельца. */
const RANK: Record<BoardAssumption['level'], number> = { approve: 3, inform: 2, record: 1 }

const list = computed(() =>
  (board.value?.assumptions ?? [])
    .filter((a) => a.system === props.task.system && (a.task === props.task.key || a.redoTask === props.task.key))
    .sort((a, b) => RANK[b.level] - RANK[a.level] || Date.parse(b.at) - Date.parse(a.at)),
)

/** Эта задача — переделка: в неё собраны допущения, которые владелец не принял. */
const redo = computed(() => list.value.some((a) => a.redoTask === props.task.key))
/** В разбор идут две нижние ступени. Верхняя ждёт ответа на карточке решения и считается отдельно. */
const unsorted = computed(() => list.value.filter((a) => a.status === 'open' && a.level !== 'approve').length)

/** Разделы, которые заденет допущение: самые глубокие первыми. */
const touches = (a: BoardAssumption) =>
  a.touches
    .map((x) => ({ section: x.section, level: TOUCH_DEPTH[x.depth].level }))
    .sort((one, other) => other.level - one.level)

const state = (a: BoardAssumption): string =>
  a.status === 'ok'
    ? 'принято'
    : a.status === 'redo'
      ? 'на переделке'
      : a.status === 'withdrawn'
        ? 'отозвано'
        : a.level === 'approve'
          ? 'ждёт вас'
          : 'не разобрано'
</script>

<template>
  <template v-if="list.length">
    <header class="sh">
      <h2>{{ redo ? 'Что переделать' : 'Допущения' }}</h2>
      <p>{{ unsorted ? `Не разобрано ${unsorted} из ${list.length}` : '' }}</p>
    </header>
    <div class="als">
      <NuxtLink v-for="a in list" :key="a.id" class="mini al" :to="`/assume/${a.id}`">
        <b>{{ a.text }}</b>
        <small>
          <span v-for="z in touches(a)" :key="z.section" class="uz"><span class="dz" :class="`d${z.level}`" aria-hidden="true"><i /></span>{{ z.section }}</span>
          <span :class="{ youl: a.level === 'approve' && a.status === 'open' }">{{ state(a) }}</span>
        </small>
      </NuxtLink>
    </div>
  </template>
</template>
