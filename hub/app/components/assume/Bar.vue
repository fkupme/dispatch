<script setup lang="ts">
import type { BoardAssumption } from '#shared/board'
import { pl } from '~/utils/format'
import { mergeTouches } from './-assume'

// Полоса разбора внизу журнала: сколько отмечено, что заденет переделка и что с отмеченным сделать.
const props = defineProps<{
  /** Отмеченные допущения. */
  picked: BoardAssumption[]
  /** Есть ли в журнале что разбирать: тогда пустая полоса подсказывает, с чего начать. */
  anyOpen: boolean
  /** Раскрыта ли форма «На переделку». */
  redo: boolean
  locked: boolean
}>()
const emit = defineEmits<{
  accept: []
  toggleRedo: []
  clear: []
  /** Отправить отмеченное на переделку. Комментарий может быть пустым. */
  send: [note: string]
}>()
const { board, name } = useBoard()

const note = ref('')
// Форму закрыли — начатый комментарий не переносим на следующую пачку.
watch(
  () => props.redo,
  (open) => {
    if (!open) note.value = ''
  },
)

const hit = computed(() => mergeTouches(props.picked))
const systems = computed(() => [...new Set(props.picked.map((a) => a.system))])

/** Задача на переделку у каждой системы своя, и об этом сказано до нажатия. */
const sendLabel = computed(() => {
  const s = systems.value.length
  const n = props.picked.length
  if (s > 1) return `Создать ${s} ${pl(s, 'задачу', 'задачи', 'задач')}, по одной на систему`
  return n > 1 ? `Создать одну задачу на ${n}` : 'Создать задачу'
})

const listNames = (l: string[]): string => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} и ${l.at(-1)}`)
const receivers = computed(() => {
  const names = systems.value.map((id) => {
    const o = board.value?.systems.find((s) => s.id === id)?.orchestrator
    return o ? name(o) : 'Оркестратор'
  })
  return `${listNames(names)} ${names.length > 1 ? 'получат список и назначат' : 'получит список и назначит'}, кто переделает.`
})
</script>

<template>
  <div v-if="picked.length" class="ab">
    <p>
      <b>Отмечено {{ picked.length }}.</b> <template v-if="hit.length">Переделка заденет: <span v-for="t in hit" :key="t.section" class="uz"><AssumeDepth :depth="t.depth" />{{ t.section }}</span></template><template v-else>Разделы продукта переделка не заденет.</template>
    </p>
    <div class="abb">
      <button class="bt big" :class="{ snd: !redo }" type="button" :disabled="locked" @click="emit('accept')">Принять {{ picked.length }}</button>
      <button class="bt big" type="button" data-k="rdo" :aria-expanded="redo" :disabled="locked" @click="emit('toggleRedo')">На переделку</button>
      <button class="bt big gh" type="button" @click="emit('clear')">Снять отметки</button>
    </div>
    <form v-if="redo" class="rt" @submit.prevent="emit('send', note.trim())">
      <label class="fld">
        <span>Как правильно, можно не писать</span>
        <textarea v-model="note" rows="2" data-k="rd" />
      </label>
      <div>
        <button class="bt snd" type="submit" :disabled="locked">{{ sendLabel }}</button>
        <small>{{ receivers }}</small>
      </div>
    </form>
  </div>
  <div v-else-if="anyOpen" class="ab off">
    <p>Отметьте строки, чтобы принять их или отправить на переделку одной задачей. Число под разделом — сколько допущений его заденут, нажмите, чтобы отобрать.</p>
  </div>
</template>
