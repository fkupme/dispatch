<script setup lang="ts">
import { PARAMS } from '#shared/quality'
import { LEVEL, dayLabel, verdictOf } from '~/components/quality/-grade'
import { hm, pl } from '~/utils/format'

// Экран «Качество»: восемь параметров работы системы за день, ход по дням и загрузка по часам.
// Названия, единицы и пороги приходят из контракта (shared/quality.ts).
const { board, sys } = useBoard()
const { reports, errors, busy, load } = useQuality()

const all = computed(() => sys.value === 'all')
const report = computed(() => reports.value[sys.value])
const days = computed(() => report.value?.days ?? [])
const error = computed(() => (all.value ? Object.values(errors.value)[0] : errors.value[sys.value]) ?? '')

/** Выбранный день. null — самый новый: после полуночи экран сам перейдёт на следующий. */
const picked = ref<string | null>(null)
watch(sys, () => (picked.value = null))
const day = computed(() => days.value.find((d) => d.day === picked.value) ?? days.value[0])
const dayKey = computed<string>({
  get: () => day.value?.day ?? '',
  set: (value) => (picked.value = value === days.value[0]?.day ? null : value),
})
const verdict = computed(() => (day.value ? verdictOf(day.value) : null))
const facts = computed(() => {
  const d = day.value
  if (!d) return ''
  return `${dayLabel(d.day)}, ${hm(d.from)}–${d.partial ? 'сейчас' : hm(d.to)}. ${pl(d.agents, 'Работал', 'Работали', 'Работали')} ${d.agents} ${pl(d.agents, 'агент', 'агента', 'агентов')}.`
})

// Пришли с другого экрана — фокус на заголовок, как в макете. При первом открытии страницы фокус не трогаем.
const heading = ref<HTMLElement | null>(null)
onMounted(() => {
  if (window.history.state?.back) heading.value?.focus()
})
</script>

<template>
  <div class="cols" :class="day && !all ? 'qy' : 'one'">
    <main id="main" class="sheet">
      <header class="fh qy-f">
        <h1 ref="heading" tabindex="-1">Качество работы системы</h1>
        <small>Пороги предварительные</small>
        <p v-if="all">Последний день каждой системы, оценки от 1 до 5. Нажмите на строку, чтобы открыть систему.</p>
        <template v-else-if="day">
          <p>{{ verdict?.text }}</p>
          <small class="wide">{{ facts }}</small>
        </template>
      </header>

      <!-- Прежние данные есть, а свежие не пришли: показываем прежние и говорим об этом. -->
      <div v-if="error && (all || report)" class="qy-e" role="alert">
        <p>Показатели не обновились. {{ error }}</p>
        <button class="bt" type="button" :disabled="busy" @click="load">Повторить</button>
      </div>

      <template v-if="all">
        <QualitySystems v-if="board?.systems.length" :reports="reports" :errors="errors" />
        <p v-else class="nil">Систем ещё нет.</p>
      </template>
      <template v-else-if="day">
        <QualityDays v-model="dayKey" :days="days" />
        <ul class="lg qy-k">
          <li v-for="(l, key) in LEVEL" :key="key"><QualityLevel :level="key" aria-hidden="true" />{{ l.label }}</li>
          <li>без знака — для справки или нет данных</li>
        </ul>
        <div class="qy-g">
          <QualityCard
            v-for="p in PARAMS"
            :key="p.key"
            :def="p"
            :param="day.params.find((x) => x.key === p.key)"
            :weakest="verdict?.weakest === p.key"
          />
        </div>
      </template>
      <p v-else-if="report" class="nil">Показатели появятся после первого дня работы команды.</p>
      <div v-else-if="error" class="qy-e" role="alert">
        <p>Показатели не загрузились. {{ error }}</p>
        <button class="bt" type="button" :disabled="busy" @click="load">Повторить</button>
      </div>
      <p v-else class="nil" role="status">Загружаем показатели…</p>
    </main>
    <aside v-if="day && !all" class="pane side">
      <QualityHistory v-model="dayKey" :days="days" />
      <QualityHours :day="day" />
    </aside>
  </div>
</template>
