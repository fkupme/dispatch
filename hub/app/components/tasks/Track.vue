<script setup lang="ts">
import type { TaskStatus } from '#shared/board'
import { TASK_STATUS } from '~/utils/format'

// Семь состояний задачи одной линией: пять по порядку и два тупика, «Стоит» и «Устарело».
const props = defineProps<{ status: TaskStatus }>()

const LINE: TaskStatus[] = ['PENDING', 'READY', 'RUNNING', 'REVIEW', 'ACCEPTED']
const X: Partial<Record<TaskStatus, number>> = { PENDING: 60, READY: 190, RUNNING: 320, REVIEW: 450, ACCEPTED: 580 }

// Докуда задача дошла по основной линии. «Стоит» ответвляется от «В работе»,
// «Устарело» может случиться где угодно, поэтому пройденного пути у него нет.
const at = computed(() => (props.status === 'BLOCKED' ? 2 : LINE.indexOf(props.status)))
const reached = computed(() => {
  const k = at.value > 0 ? LINE[at.value] : undefined
  return k ? (X[k] ?? null) : null
})

interface Point {
  status: TaskStatus
  cls: string
  cx: number
  cy: number
  r: number
  tx: number
  ty: number
  anchor: 'start' | 'middle' | 'end'
}

function point(k: TaskStatus, cx: number, cy: number, anchor: Point['anchor']): Point {
  const current = props.status === k
  const i = LINE.indexOf(k)
  const passed = at.value >= 0 && i >= 0 && (i < at.value || (props.status === 'BLOCKED' && k === 'RUNNING'))
  return {
    status: k,
    cls: current ? `cur ${k}` : passed ? 'ps' : '',
    cx,
    cy,
    r: current ? 8 : 5,
    // Подпись на линии стоит под точкой, у тупика — сбоку от неё.
    tx: cx + (anchor === 'start' ? 16 : anchor === 'end' ? -16 : 0),
    ty: anchor === 'middle' ? cy + 24 : cy + 5,
    anchor,
  }
}

const points = computed<Point[]>(() => [
  ...LINE.map((k) => point(k, X[k] ?? 0, 24, 'middle')),
  point('BLOCKED', 386, 70, 'start'),
  point('STALE', 256, 70, 'end'),
])
</script>

<template>
  <svg class="trk7" viewBox="0 0 640 92" role="img" :aria-label="`Состояние: ${TASK_STATUS[status]}`">
    <path d="M60 24H580" />
    <path class="sd" d="M340 24l46 46" />
    <path class="sd" d="M210 24l46 46" />
    <path v-if="reached !== null" class="ps" :d="`M60 24H${reached}`" />
    <path v-if="status === 'BLOCKED'" class="bl" d="M320 24h20l46 46" />
    <g v-for="p in points" :key="p.status" :class="p.cls">
      <circle :cx="p.cx" :cy="p.cy" :r="p.r" />
      <text :x="p.tx" :y="p.ty" :text-anchor="p.anchor">{{ TASK_STATUS[p.status] }}</text>
    </g>
  </svg>
</template>
