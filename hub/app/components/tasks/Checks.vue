<script setup lang="ts">
import type { TaskCheck } from '#shared/board'

// Проверки задачи с доказательствами. Состояний три: ждёт, пройдена, не пройдена.
// Причина непройденной проверки раскрыта сразу.
defineProps<{ checks: TaskCheck[] }>()

// Классы строк — из стилей макета: r-ok, r-fail, r-wait.
const VIEW: Record<TaskCheck['state'], { cls: string; label: string }> = {
  passed: { cls: 'ok', label: 'пройдена' },
  failed: { cls: 'fail', label: 'не пройдена' },
  open: { cls: 'wait', label: 'ждёт' },
}

/** Что владелец раскрыл или свернул сам: номер проверки → раскрыто. */
const toggled = ref<Record<number, boolean>>({})
const isOpen = (c: TaskCheck): boolean => toggled.value[c.id] ?? c.state === 'failed'
function toggle(c: TaskCheck): void {
  toggled.value = { ...toggled.value, [c.id]: !isOpen(c) }
}

// Вида у доказательства нет: это просто текст. Переносы строк в нём значимы (вывод команды),
// поэтому многострочный текст показываем как есть, а одну строку — обычным абзацем.
const isLog = (text: string): boolean => text.includes('\n')
</script>

<template>
  <ul class="chk">
    <li v-for="c in checks" :key="c.id" :class="`r-${VIEW[c.state].cls}`">
      <span class="ci"><UiIc v-if="c.state === 'passed'" name="ok" /><UiIc v-else-if="c.state === 'failed'" name="x" /></span>
      <b>{{ c.title }}</b>
      <span class="cr">{{ VIEW[c.state].label }}</span>
      <button v-if="c.evidence" class="lk" type="button" :aria-expanded="isOpen(c)" @click="toggle(c)">доказательство</button>
      <span v-else class="nev">доказательств нет</span>
      <div v-if="c.evidence && isOpen(c)" class="evd">
        <pre v-if="isLog(c.evidence)">{{ c.evidence }}</pre>
        <p v-else>{{ c.evidence }}</p>
      </div>
    </li>
  </ul>
</template>
