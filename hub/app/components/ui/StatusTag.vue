<script setup lang="ts">
import type { TaskStatus } from '#shared/board'
import { TASK_STATUS } from '~/utils/format'

defineProps<{ status: TaskStatus }>()
</script>

<template>
  <span class="st" :class="`s-${status}`"><i />{{ TASK_STATUS[status] }}</span>
</template>
