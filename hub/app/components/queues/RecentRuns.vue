<script setup lang="ts">
import type { RunItem } from '#shared/board'
import { dur, hm, when } from '~/utils/format'

// Последние тяжёлые прогоны выбранной системы: что прошло, что упало и когда.
const { board, inSys, name } = useBoard()

const runs = computed(() => (board.value?.runs ?? []).filter(inSys).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)))

const meta = (r: RunItem): string => [r.agent ? name(r.agent) : null, dur(r.minutes)].filter(Boolean).join(', ')

// Итог прогона приходит свободным текстом. Короткий, до 14 знаков, стоит в строке рядом с исходом.
// Длинный уходит под строку: две строки и «Целиком».
// Исход мы пишем сами («прошёл», «упал»), поэтому то же слово в начале итога убираем: иначе выйдет «прошёл прошло 6 из 6».
const note = (r: RunItem): string => (r.note ?? '').trim().replace(/^(прош[ёе]л|прошло|прошла|упал|упало|упала)[\s,:—-]+/i, '')
const isLong = (r: RunItem): boolean => note(r).length > 14
const verdict = (r: RunItem): string =>
  `${r.result === 'ok' ? 'прошёл' : 'упал'}${note(r) && !isLong(r) ? ` ${note(r)}` : ''}`

/** Какие длинные итоги раскрыты целиком: номер прогона → да. */
const opened = ref<Record<number, boolean>>({})
function toggle(r: RunItem): void {
  opened.value = { ...opened.value, [r.id]: !opened.value[r.id] }
}
</script>

<template>
  <section>
    <header class="sh"><h2>Последние прогоны</h2></header>
    <ul v-if="runs.length" class="rn">
      <li v-for="r in runs" :key="r.id" :class="r.result">
        <UiIc :name="r.result === 'ok' ? 'ok' : 'x'" />
        <div>
          <b>{{ r.label }}</b><small>{{ meta(r) }}</small>
        </div>
        <span>{{ verdict(r) }}</span>
        <time :datetime="r.at" :title="when(r.at, board?.now ?? r.at)">{{ hm(r.at) }}</time>
        <div v-if="isLong(r)" class="rnn">
          <p :class="{ cl: !opened[r.id] }">{{ note(r) }}</p>
          <button class="lk" type="button" :aria-expanded="Boolean(opened[r.id])" @click="toggle(r)">
            {{ opened[r.id] ? 'Свернуть' : 'Целиком' }}
          </button>
        </div>
      </li>
    </ul>
    <p v-else class="nil">Прогонов ещё не было.</p>
  </section>
</template>
