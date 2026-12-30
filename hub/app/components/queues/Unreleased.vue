<script setup lang="ts">
import { releaseWait, taskTo } from '~/components/tasks/Card.vue'
import { dur, minutesBetween } from '~/utils/format'

// Принятое, но не выпущенное: работа готова и лежит. Чем дольше лежит, тем длиннее полоса.
const { board, inSys } = useBoard()

const lying = computed(() => {
  const b = board.value
  if (!b) return { rows: [], longest: 1, anyAccepted: false }
  const found = b.tasks
    .filter((t) => inSys(t) && t.status === 'ACCEPTED' && !t.releasedAt)
    .map((t) => ({ task: t, minutes: minutesBetween(t.acceptedAt ?? t.updatedAt, b.now) }))
    .sort((one, other) => other.minutes - one.minutes)
  const longest = Math.max(1, ...found.map((r) => r.minutes))
  return {
    longest,
    rows: found.map((r) => ({ ...r, share: (r.minutes / longest) * 100, wait: releaseWait(r.task, b.decisions) })),
    anyAccepted: b.tasks.some((t) => inSys(t) && t.status === 'ACCEPTED'),
  }
})
</script>

<template>
  <section class="rel">
    <header>
      <h2>Принято, но не выпущено</h2>
      <p>{{ lying.rows.length ? `Дольше всего лежит ${dur(lying.longest)}` : '' }}</p>
    </header>
    <table v-if="lying.rows.length">
      <thead>
        <tr><th>Задача</th><th>Лежит</th><th>Чего ждёт</th></tr>
      </thead>
      <tbody>
        <tr v-for="r in lying.rows" :key="`${r.task.system}/${r.task.key}`">
          <td>
            <NuxtLink class="lk" :to="taskTo(r.task)">{{ r.task.title }}</NuxtLink>
            <small><UiSysTag :system="r.task.system" /><span>{{ r.task.key }}</span></small>
          </td>
          <td><span class="ag2"><i :style="{ width: `${r.share}%` }" /></span>{{ dur(r.minutes) }}</td>
          <td>
            <NuxtLink v-if="r.wait.decision" class="youl" :to="`/decide/${encodeURIComponent(r.wait.decision)}`">{{ r.wait.text }}</NuxtLink>
            <template v-else>{{ r.wait.text }}</template>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-else class="nil">{{ lying.anyAccepted ? 'Всё принятое уже выпущено.' : 'Принятых задач ещё нет.' }}</p>
  </section>
</template>
