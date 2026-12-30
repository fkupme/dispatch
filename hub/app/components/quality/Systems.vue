<script setup lang="ts">
import { PARAMS, type QualityReport } from '#shared/quality'
import { dayLabel, scoreOfParam, toneOf } from './-grade'

// «Все системы»: по строке на систему, её последний день и восемь оценок.
const props = defineProps<{ reports: Record<string, QualityReport>; errors: Record<string, string> }>()
const { board, setSystem } = useBoard()

const rows = computed(() =>
  (board.value?.systems ?? []).map((s) => {
    const report = props.reports[s.id]
    const error = props.errors[s.id]
    const day = report?.days[0]
    return { id: s.id, name: s.name, day, empty: day ? '' : error ? `не загрузилось: ${error}` : report ? 'событий ещё нет' : 'загружаем…' }
  }),
)
</script>

<template>
  <table class="qy-t all">
    <thead>
      <tr>
        <th scope="col">Система</th>
        <th scope="col">Последний день</th>
        <th v-for="p in PARAMS" :key="p.key" scope="col">{{ p.title }}</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="r in rows" :key="r.id" @click="setSystem(r.id)">
        <!-- Щелчок ловит строка, кнопка нужна клавиатуре. -->
        <th scope="row"><button type="button">{{ r.name }}</button></th>
        <template v-if="r.day">
          <td>{{ dayLabel(r.day.day) }}<small v-if="r.day.partial">идёт</small></td>
          <td v-for="p in PARAMS" :key="p.key"><span class="qy-m" :class="`q-${toneOf(scoreOfParam(r.day, p.key))}`">{{ scoreOfParam(r.day, p.key) ?? '—' }}</span></td>
        </template>
        <td v-else :colspan="PARAMS.length + 1" class="no">{{ r.empty }}</td>
      </tr>
    </tbody>
  </table>
</template>
