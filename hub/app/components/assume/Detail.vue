<script setup lang="ts">
import type { BoardAssumption } from '#shared/board'
import { TOUCH_DEPTH, when } from '~/utils/format'
import { assumptionLabel, byDepth, reviewable, useAssumeScreen } from './-assume'

// Карточка допущения: что решил агент, что заденет ошибка и что с этим сейчас.
// Стоит в правой колонке, а на узком экране — под своей строкой.
const props = defineProps<{ assumption: BoardAssumption }>()
const { board, name } = useBoard()
const { locked, acceptOne, redoOne, returnOne } = useAssumeScreen()

const a = computed(() => props.assumption)
const now = computed(() => board.value?.now ?? a.value.at)
const hits = computed(() => byDepth(a.value.touches))

/** Ветка с сообщением «решил сам», которым агент сообщил о допущении. */
const talk = computed(() =>
  (board.value?.threads ?? []).find((t) => t.messages.some((m) => m.id === a.value.message || m.assumption === a.value.id)),
)
/** Карточка в «Требует решения». Систему пишем в адрес: ключи разных систем могут совпасть. */
const answerTo = computed(() =>
  a.value.decision ? { path: `/decide/${encodeURIComponent(a.value.decision)}`, query: { s: a.value.system } } : null,
)
</script>

<template>
  <section class="adt">
    <p class="dm">
      <span>{{ assumptionLabel(a) }}</span><UiRefLink v-if="a.task" :id="a.task" :system="a.system" /><span>{{ when(a.at, now) }}</span>
    </p>
    <h2>{{ a.text }}</h2>
    <NuxtLink v-if="a.agent" class="mini pp" :to="`/agents/${encodeURIComponent(a.agent)}`">
      <UiFace :who="a.agent" /><b>{{ name(a.agent) }}</b>
    </NuxtLink>
  </section>

  <section>
    <h3>Если это не так</h3>
    <p v-if="a.about === 'work'" class="gl">Изменится организация работы. Разделы продукта не задеты.</p>
    <ul v-else class="hz">
      <li v-for="t in hits" :key="t.section">
        <AssumeDepth :depth="t.depth" /><b>{{ t.section }}</b><span>{{ TOUCH_DEPTH[t.depth].long }}</span>
      </li>
    </ul>
  </section>

  <section>
    <h3>Что сейчас</h3>
    <p class="gl">
      <template v-if="a.status === 'ok'">Вы приняли.</template>
      <template v-else-if="a.status === 'redo' && a.redoTask">Отправлено на переделку, задача <UiRefLink :id="a.redoTask" :system="a.system" />.</template>
      <template v-else-if="a.status === 'redo'">Вы ответили, как правильно.</template>
      <template v-else-if="a.withdrawn">
        Отозвано<template v-if="a.withdrawn.by">: {{ name(a.withdrawn.by) }}</template>, {{ when(a.withdrawn.at, now) }}. Причина: {{ a.withdrawn.reason }}
      </template>
      <template v-else-if="a.level === 'approve'">Работа не начата, агент ждёт вас и делает другое.</template>
      <template v-else-if="a.level === 'inform'">Сделано. Вам ушло сообщение<template v-if="talk">, <NuxtLink class="lk" :to="`/feed/${talk.id}`">открыть</NuxtLink></template>.</template>
      <template v-else>Сделано и записано. Сообщения вам не было.</template>
    </p>
    <div class="abb">
      <template v-if="reviewable(a)">
        <button class="bt" type="button" :disabled="locked" @click="acceptOne(a)">Принять</button>
        <button class="bt" type="button" :disabled="locked" @click="redoOne(a)">На переделку</button>
      </template>
      <NuxtLink v-else-if="a.status === 'open' && answerTo" class="bt you" :to="answerTo">Ответить</NuxtLink>
      <!-- Верхнюю ступень отменяют в карточке решения, а не здесь. -->
      <button
        v-else-if="a.status === 'ok' && a.level !== 'approve' && a.undoable"
        class="bt"
        type="button"
        :disabled="locked"
        @click="returnOne(a)"
      >
        Вернуть в разбор
      </button>
    </div>
  </section>
</template>
