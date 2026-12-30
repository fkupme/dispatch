<script setup lang="ts">
import type { BoardAssumption } from '#shared/board'
import { when } from '~/utils/format'
import { assumptionTo, depthOf, reviewable, useAssumeScreen } from './-assume'

// Строка журнала: отметка, само допущение и глубина по каждому разделу таблицы.
const props = defineProps<{
  assumption: BoardAssumption
  /** Разделы-столбцы таблицы, в которой стоит строка. */
  cols: string[]
}>()
const { board, name, task } = useBoard()
const { current, filter, isChecked, toggle } = useAssumeScreen()

const a = computed(() => props.assumption)
const now = computed(() => board.value?.now ?? a.value.at)
const open = computed(() => reviewable(a.value))
const cur = computed(() => current.value?.id === a.value.id)
const checked = computed(() => open.value && isChecked(a.value.id))
const taskTitle = computed(() => (a.value.task ? (task(a.value.system, a.value.task)?.title ?? a.value.task) : null))
/** Столбец, по которому сейчас отобрана эта таблица. */
const hot = computed(() => (filter.value?.system === a.value.system ? filter.value.section : null))
const cells = computed(() => props.cols.map((section) => ({ section, depth: depthOf(a.value, section) })))
</script>

<template>
  <div class="ar" :class="{ cur, on: checked }" :data-flip="a.id">
    <label v-if="open" class="ck">
      <input type="checkbox" :checked="checked" :aria-label="`Отметить: ${a.text}`" @change="toggle(a.id)" />
    </label>
    <!-- Не разобрано, но отметить нельзя: допущение ждёт «да» владельца в очереди решений. -->
    <span v-else class="ck">
      <UiLamp v-if="a.status === 'open'" state="you" />
      <UiIc v-else :name="a.status === 'withdrawn' ? 'cancel' : a.status === 'redo' ? 'undo' : 'ok'" />
    </span>
    <NuxtLink class="ax" :to="assumptionTo(a)" data-nav :data-id="a.id" :aria-current="cur ? 'true' : undefined">
      <b>{{ a.text }}</b>
      <small>
        <span v-if="a.agent">{{ name(a.agent) }}</span><span v-if="taskTitle">{{ taskTitle }}</span><span>{{ when(a.at, now) }}</span><span v-if="a.about === 'work'">организация работы</span><span v-if="a.redoTask">переделка {{ a.redoTask }}</span><span v-if="a.withdrawn">отозвано: {{ a.withdrawn.reason }}</span>
      </small>
    </NuxtLink>
    <span v-for="c in cells" :key="c.section" class="az" :class="{ hot: hot === c.section }">
      <AssumeDepth v-if="c.depth" :depth="c.depth" :section="c.section" />
    </span>
  </div>
  <div v-if="cur" class="under ad"><AssumeDetail :assumption="a" /></div>
</template>
