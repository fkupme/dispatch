<script setup lang="ts">
import type { BoardTask } from '#shared/board'
import { holdOf, taskTo } from '~/components/tasks/Card.vue'
import { TASK_ORDER, TASK_STATUS, dur, minutesBetween } from '~/utils/format'

// Список задач по состояниям. Сверху то, что стоит: с него владелец начинает.
const props = defineProps<{
  tasks: BoardTask[]
  current: BoardTask | null
  /** Что написать, когда под фильтр не попала ни одна задача. */
  emptyText: string
}>()
const { board, name } = useBoard()
const router = useRouter()

/** Третья подпись в строке: у стоящей задачи — кого ждёт и сколько, у остальных — кто отвечает. */
function who(t: BoardTask): { text: string; you: boolean } | null {
  if (t.status === 'BLOCKED') {
    const h = holdOf(t)
    if (!h) return null
    const stands = dur(minutesBetween(h.since, board.value?.now ?? h.since))
    return { text: `ждёт ${h.to === 'you' ? 'вас' : name(h.to)} ${stands}`, you: h.to === 'you' }
  }
  return { text: t.owner ? name(t.owner) : 'никто не взял', you: false }
}

const groups = computed(() =>
  TASK_ORDER.map((status) => ({
    status,
    rows: props.tasks.filter((t) => t.status === status).map((t) => ({ task: t, who: who(t) })),
  })).filter((g) => g.rows.length),
)

// Стрелки вверх и вниз сразу открывают соседнюю задачу. Адрес заменяем, а не добавляем:
// иначе «назад» пришлось бы нажимать по разу на каждую стрелку.
const list = ref<HTMLElement | null>(null)
function onKey(e: KeyboardEvent, t: BoardTask): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  const flat = groups.value.flatMap((g) => g.rows.map((r) => r.task))
  const i = flat.indexOf(t) + (e.key === 'ArrowDown' ? 1 : -1)
  const next = flat[i]
  if (!next) return
  list.value?.querySelectorAll<HTMLElement>('[data-nav]')[i]?.focus()
  void router.replace(taskTo(next))
}
</script>

<template>
  <div ref="list" data-list>
    <section v-for="g in groups" :key="g.status" class="qg">
      <header>
        <h3 class="st" :class="`s-${g.status}`"><i />{{ TASK_STATUS[g.status] }}</h3>
        <span>{{ g.rows.length }}</span>
      </header>
      <NuxtLink
        v-for="r in g.rows"
        :key="`${r.task.system}/${r.task.key}`"
        class="tk"
        data-nav
        :to="taskTo(r.task)"
        :aria-current="r.task === current ? 'true' : undefined"
        @keydown="onKey($event, r.task)"
      >
        <b>{{ r.task.title }}</b>
        <small>
          <UiSysTag :system="r.task.system" /><span>{{ r.task.key }}</span><span v-if="r.who" :class="{ youl: r.who.you }">{{ r.who.text }}</span>
        </small>
      </NuxtLink>
    </section>
    <p v-if="!groups.length" class="nil">{{ emptyText }}</p>
  </div>
</template>
