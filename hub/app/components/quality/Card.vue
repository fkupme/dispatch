<script setup lang="ts">
import { METRIC_BY_ID, type QParam, type QParamDef } from '#shared/quality'
import { metricTip, toneOf, withUnit } from './-grade'

// Карточка параметра: оценка, вопрос, на который он отвечает, показатели и то, чего хаб не видит.
const props = defineProps<{
  def: QParamDef
  /** Нет — сервер не прислал этот параметр за день. */
  param: QParam | undefined
  /** Самый слабый параметр дня. */
  weakest: boolean
}>()

const score = computed(() => props.param?.score ?? null)
const rows = computed(() =>
  (props.param?.metrics ?? []).flatMap((m) => {
    const def = METRIC_BY_ID[m.id]
    return def ? [{ ...m, def, tip: metricTip(def) }] : []
  }),
)
</script>

<template>
  <section class="qy-c" :class="{ weak: weakest }" :aria-labelledby="`qy-${def.key}`">
    <header>
      <h2 :id="`qy-${def.key}`">{{ def.title }}</h2>
      <p class="qy-s" :class="`q-${toneOf(score)}`" role="img" :aria-label="score === null ? 'Оценки нет' : `Оценка ${score} из 5`">
        <span class="qy-p"><i v-for="n in 5" :key="n" :class="{ on: score !== null && n <= score }" /></span>
        <b>{{ score ?? '—' }}</b>
      </p>
    </header>
    <p class="qy-q">{{ def.question }}</p>
    <ul>
      <li v-for="m in rows" :key="m.id" tabindex="0" :data-tip="`${m.tip.title}|${m.tip.text}`" :aria-description="m.tip.text">
        <QualityLevel v-if="m.level" :level="m.level" />
        <span v-else />
        <span class="qy-n">{{ m.def.label }}<small v-if="m.note">{{ m.note }}</small></span>
        <b v-if="m.value !== null" class="qy-v">{{ withUnit(m.def, m.value) }}</b>
        <span v-else class="qy-v no">нет данных</span>
      </li>
    </ul>
    <p v-if="def.blind" class="qy-b">Хаб не видит: {{ def.blind }}</p>
  </section>
</template>
