<script setup lang="ts">
import { clockOf } from './-model'
import { useLinks } from './-useLinks'

// Прокрутка дня под картой: проиграть, что было без владельца, или поставить любую минуту.
// Метки на шкале — сообщения. Повторяет footer.tml и clock из принятого макета (docs/design/mockup.js).
const { messages, now, left, start, nothingMissed, moment, playing, togglePlay, scrub, goLive, stage } = useLinks()

const percent = (t: number): string => `${((t - start.value) / Math.max(1, now.value - start.value)) * 100}%`
const marks = computed(() =>
  messages.value.filter((m) => m.at >= start.value).map((m) => ({ id: m.id, cls: m.to.includes('you') ? 't-you' : `t-${m.cls}`, left: percent(m.at) })),
)

// Ползунок ходит по целым минутам, правый край округлён вверх: доведённый до конца, он всегда значит «сейчас».
const min = computed(() => Math.floor(start.value))
const max = computed(() => Math.ceil(now.value))
const value = computed(() => (moment.value.live ? max.value : Math.round(moment.value.t)))
const clock = computed(() => clockOf(moment.value.t))
const fromNow = computed(() => moment.value.live || moment.value.t >= now.value - 1)

const play = ref<HTMLButtonElement | null>(null)
async function backToNow(): Promise<void> {
  goLive()
  stage.wake()
  await nextTick()
  play.value?.focus()
}
const onInput = (e: Event): void => scrub(Number((e.target as HTMLInputElement).value))
</script>

<template>
  <footer class="tml">
    <button ref="play" class="bt" type="button" :disabled="!playing && fromNow && nothingMissed" @click="togglePlay">
      <!-- Значка «пауза» в общем наборе пока нет. -->
      <svg v-if="playing" class="ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.500 4v8M10.500 4v8" /></svg>
      <UiIc v-else name="run" />
      <span>{{ playing ? 'Пауза' : fromNow ? 'Показать, что было без вас' : 'Дальше' }}</span>
    </button>
    <div class="trr">
      <i class="gone" :style="{ left: percent(left) }" />
      <i v-for="m in marks" :key="m.id" class="tm3" :class="m.cls" :style="{ left: m.left }" />
      <input
        id="lr"
        type="range"
        :min="min"
        :max="max"
        step="1"
        :value="value"
        :style="{ '--p': percent(moment.t) }"
        :aria-valuetext="clock"
        aria-label="Время на карте"
        @input="onInput"
      />
    </div>
    <b id="lc">{{ moment.live ? 'сейчас' : clock }}</b>
    <button v-if="!moment.live" class="bt" type="button" @click="backToNow">К текущему</button>
  </footer>
</template>
