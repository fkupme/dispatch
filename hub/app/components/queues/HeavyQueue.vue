<script setup lang="ts">
import type { QueueItem } from '#shared/board'
import { dur, hm, minutesBetween } from '~/utils/format'

// Очередь тяжёлых прогонов: идущий и те, кто стоит за ним, на одной шкале времени.
const { board, inSys, name } = useBoard()

interface Row {
  item: QueueItem
  running: boolean
  meta: string
  eta: string
  /** Отрезок на шкале, %. null — время не посчитать. */
  bar: { left: number; width: number; done: number | null } | null
  /** Прогон идёт дольше обычного: usual — где кончается обычная длина, extra — сколько набежало сверх неё, %. */
  over: { usual: number; extra: number } | null
}

const plan = computed(() => {
  const b = board.value
  if (!b) return null
  const now = b.now
  // Идущий прогон ставим первым: от него отсчитывается начало всех, кто стоит за ним.
  const items = [...b.queue.filter((x) => x.state === 'running'), ...b.queue.filter((x) => x.state !== 'running')]
  const clock = (t: number): string => hm(new Date(Date.parse(now) + t * 60000).toISOString())
  const who = (item: QueueItem): string | null => (item.agent ? name(item.agent) : null)
  const meta = (item: QueueItem, state: string): string => [who(item), state].filter(Boolean).join(', ')
  const stands = (item: QueueItem): string => meta(item, `ждёт ${dur(minutesBetween(item.queuedAt, now))}`)

  // Всё считаем в минутах от «сейчас»: начало идущего прогона отрицательное.
  const run = items[0]?.state === 'running' ? items[0] : undefined
  const began = run ? -minutesBetween(run.startedAt ?? run.queuedAt, now) : 0
  // Сколько идущий прогон перебрал сверх обычной длины. Обычная длина неизвестна — перебора не видим.
  const typical = run?.typicalMin ?? null
  const extra = typical !== null ? -(began + typical) : 0

  if (run && typical !== null && extra >= 0.5) {
    // Прогон дольше обычного: когда он кончится, неизвестно. Шкала идёт до времени, когда он оборвётся сам,
    // а начало следующих не обещаем.
    const abort = began + run.maxMinutes
    const to = Math.max(abort, 0)
    const x = (t: number): number => Math.min(100, ((t - began) / (to - began)) * 100)
    const usual = x(began + typical)
    const rows: Row[] = items.map((item, i) =>
      item === run
        ? {
            item,
            running: true,
            meta: meta(item, `идёт ${dur(-began)}, обычно ${dur(typical)}`),
            eta: `дольше обычного на ${dur(extra)}`,
            bar: null,
            over: { usual, extra: x(0) - usual },
          }
        : { item, running: false, meta: stands(item), eta: i === 1 ? 'следующий' : 'ждёт очереди', bar: null, over: null },
    )
    return {
      rows,
      nowAt: x(0),
      fromClock: clock(began),
      toClock: clock(to),
      note: `В ${clock(abort)} прогон оборвётся сам. До этого время начала у остальных не посчитать.`,
    }
  }

  // at — когда освободится очередь; null значит, что у кого-то впереди нет обычной длительности
  // и дальше время не посчитать.
  let at: number | null = 0
  let edge = 0
  const spans = items.map((item) => {
    const running = item === run
    const start: number | null = running ? began : at
    const end = start === null || item.typicalMin === null ? null : start + item.typicalMin
    // Следующий начнёт не раньше чем через минуту, даже если идущий вот-вот закончит.
    at = end === null ? null : Math.max(end, 1)
    if (at !== null) edge = at
    return { item, running, start, end }
  })

  const to = Math.max(edge + 1, began + 10)
  const x = (t: number): number => ((t - began) / (to - began)) * 100

  const rows: Row[] = spans.map(({ item, running, start, end }, i) => {
    let eta = ''
    if (running) {
      if (end !== null) eta = `ещё ${dur(Math.max(end, 1))}`
    } else {
      // Время начала не посчитать (у кого-то впереди нет обычной длительности) — говорим только место
      // в очереди, как при долгом прогоне. Впереди в этом случае всегда есть идущий, он в списке первый.
      eta = start !== null ? `начнёт в ${clock(start)}` : i === 1 ? 'следующий' : 'ждёт очереди'
    }
    const bar =
      start === null || end === null
        ? null
        : {
            left: x(start),
            width: x(end) - x(start),
            done: running && end > start ? Math.min(100, Math.max(0, (-start / (end - start)) * 100)) : null,
          }
    return { item, running, meta: running ? meta(item, `идёт ${dur(-began)}`) : stands(item), eta, bar, over: null }
  })

  // Подпись про прикидку честна, только если время начала посчитано у всех.
  const estimated = spans.every((s) => s.start !== null)
  return {
    rows,
    nowAt: x(0),
    fromClock: clock(began),
    toClock: clock(to),
    note: estimated ? 'Время начала прикинуто по прошлым таким же прогонам.' : '',
  }
})
</script>

<template>
  <section>
    <header class="sh">
      <h2>Тяжёлые прогоны</h2>
      <p>Идут по одному на весь компьютер</p>
    </header>
    <template v-if="plan?.rows.length">
      <div class="tl" role="list">
        <div v-for="r in plan.rows" :key="r.item.id" class="tq" :class="{ run: r.running, dim: !inSys(r.item) }" role="listitem">
          <div>
            <b>{{ r.item.label }}</b><small>{{ r.meta }}</small>
          </div>
          <span class="tt2">{{ r.eta }}</span>
          <div class="tb">
            <template v-if="r.over">
              <i class="ful" :style="{ left: '0', width: `${r.over.usual}%` }" />
              <i class="ovr" :style="{ left: `${r.over.usual}%`, width: `${r.over.extra}%` }" />
            </template>
            <i v-else-if="r.bar" :style="{ left: `${r.bar.left}%`, width: `${r.bar.width}%` }"><u v-if="r.bar.done !== null" :style="{ width: `${r.bar.done}%` }" /></i>
            <b :style="{ left: `${plan.nowAt}%` }" />
          </div>
        </div>
        <div class="ta" aria-hidden="true">
          <span style="left: 0">{{ plan.fromClock }}</span>
          <span :style="{ left: `${plan.nowAt}%` }"><b>сейчас</b></span>
          <span style="right: 0">{{ plan.toClock }}</span>
        </div>
      </div>
      <p v-if="plan.note" class="gl">{{ plan.note }}</p>
    </template>
    <p v-else class="nil">Очередь пуста. Тяжёлый прогон начнётся сразу.</p>
  </section>
</template>
