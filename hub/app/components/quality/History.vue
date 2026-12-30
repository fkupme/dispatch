<script setup lang="ts">
import { PARAMS, type QualityDay } from '#shared/quality'
import { dayLabel, scoreOfParam, toneOf } from './-grade'

// Ход по дням: строки — дни, столбцы — параметры, в клетке оценка.
defineProps<{ days: QualityDay[] }>()
const picked = defineModel<string>({ required: true })
</script>

<template>
  <section>
    <header class="sh"><h2>Оценки по дням</h2></header>
    <table class="qy-t">
      <thead>
        <tr>
          <th scope="col">День</th>
          <th v-for="p in PARAMS" :key="p.key" scope="col"><span>{{ p.title }}</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="d in days" :key="d.day" :aria-current="d.day === picked ? 'true' : undefined" @click="picked = d.day">
          <!-- Щелчок ловит строка, кнопка нужна клавиатуре. -->
          <th scope="row"><button type="button">{{ dayLabel(d.day) }}</button></th>
          <td v-for="p in PARAMS" :key="p.key"><span class="qy-m" :class="`q-${toneOf(scoreOfParam(d, p.key))}`">{{ scoreOfParam(d, p.key) ?? '—' }}</span></td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
