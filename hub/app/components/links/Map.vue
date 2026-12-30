<script setup lang="ts">
import type { AgentRef } from '#shared/board'
import { AGENT_STATE } from '~/utils/format'
import { type Palette, drawFrame, readPalette } from './-draw'
import type { Head } from './-draw'
import { LabelLayer } from './-labels'
import { type NodeId, isShown, linksPath } from './-model'
import { type Scene, aim, layoutScene } from './-scene'
import { dropOldPulses, useLinks } from './-useLinks'

// Сама карта: холст, подписи-ссылки поверх него, мышь и стрелки.
// Повторяет mount, draw, tick и labels из принятого макета (docs/design/mockup.js).
const { stage, flat, moving, turned, offline, agents, nodes, systems, talks, fights, knot, moment, playing, advance, selected } = useLinks()
const { camera } = stage

/** Реже этого кадры не рисуем: 30 в секунду для наблюдения хватает. */
const FRAME_MS = 30
const net = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const box = ref<HTMLElement | null>(null)

const scene = computed<Scene>(() => layoutScene(nodes.value, systems.value))
const byId = computed(() => new Map(nodes.value.map((a) => [a.id, a])))

// ---------- кадры ----------
// Всё, что меняется на каждом кадре, держим вне реактивности.
let layer: LabelLayer | null = null
let colors: Palette | null = null
let heads = new Map<NodeId, Head>()
const heights = new Map<AgentRef, number>()
let hovered: AgentRef | null = null
let frame = 0
let dirty = true
let busy = false
let drawnAt = 0
let playedAt = 0
let drag: { x: number; y: number; yaw: number; pitch: number; going: boolean } | null = null

function draw(now: number): void {
  const cv = canvas.value
  const g = cv?.getContext('2d')
  if (!cv || !g || !layer) return
  const width = cv.clientWidth
  const height = cv.clientHeight
  if (!width || !height) return
  const ratio = Math.min(2, devicePixelRatio || 1)
  if (cv.width !== Math.round(width * ratio) || cv.height !== Math.round(height * ratio)) {
    cv.width = Math.round(width * ratio)
    cv.height = Math.round(height * ratio)
    camera.snap = true
  }
  colors ??= readPalette()

  const sway = moving.value && !offline.value && !drag
  if (sway) camera.phase += Math.min(80, now - drawnAt)
  const goal = flat.value ? 1 : 0
  camera.plan = Math.abs(goal - camera.plan) < 0.004 || !moving.value ? goal : camera.plan + (goal - camera.plan) * 0.14
  if (!moving.value) camera.snap = true
  const view = aim(camera, scene.value, width, height)

  dropOldPulses(stage.pulses, now)
  const ring = moment.value.live ? knot.value : new Set<AgentRef>()
  g.setTransform(ratio, 0, 0, ratio, 0, 0)
  const result = drawFrame(g, {
    scene: scene.value,
    view,
    width,
    height,
    colors,
    plan: camera.plan,
    moment: moment.value,
    agents: nodes.value,
    talks: talks.value,
    fights: fights.value,
    knot: ring,
    focus: hovered ?? selected.value?.id ?? null,
    heights,
    pulses: stage.pulses,
    moving: moving.value,
    now,
  })
  heads = result.heads
  layer.place({
    frame: result,
    scene: scene.value,
    view,
    agents: byId.value,
    moment: moment.value,
    knot: ring,
    selected: selected.value?.id ?? null,
    hovered,
    width,
    height,
    now,
  })
  busy = result.growing || stage.pulses.length > 0 || camera.plan !== goal || sway || view.settling
  drawnAt = now
}

/** Цикл живёт, только пока экран открыт и есть что двигать. */
function tick(now: number): void {
  frame = 0
  if (!canvas.value || document.hidden) return
  if (playing.value) {
    advance(Math.min(100, now - (playedAt || now)) / 1000)
    dirty = true
  }
  playedAt = now
  if (drag || dirty || now - drawnAt >= FRAME_MS) {
    dirty = false
    draw(now)
  }
  if (playing.value || busy || dirty) frame ||= requestAnimationFrame(tick)
}
function wake(): void {
  dirty = true
  if (!frame && canvas.value && !document.hidden) frame = requestAnimationFrame(tick)
}
function relabel(): void {
  layer?.refresh()
  wake()
}

// Сменились данные: имена могли стать другой длины, места — другими.
watch(
  [nodes, systems, talks, fights, knot],
  () => {
    layer?.remeasure()
    wake()
  },
  { flush: 'post' },
)
watch([selected, flat, moving, offline], relabel, { flush: 'post' })
watch(playing, () => {
  playedAt = 0
  relabel()
})

// ---------- обход с клавиатуры: Tab входит на карту один раз, дальше ведут стрелки ----------
const stop = ref<AgentRef | null>(null)
watch(
  () => selected.value?.id,
  (id) => {
    if (id) stop.value = id
  },
  { immediate: true },
)
const visible = computed(() => new Set(nodes.value.filter((a) => isShown(a, moment.value)).map((a) => a.id)))
const tabStop = computed(() => (stop.value && visible.value.has(stop.value) ? stop.value : (agents.value.find((a) => visible.value.has(a.id))?.id ?? null)))

const DIRECTIONS: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const nodeOf = (e: Event): AgentRef | null => (e.target instanceof Element ? (e.target.closest<HTMLElement>('[data-n3]')?.dataset.n3 ?? null) : null)

function onKey(e: KeyboardEvent): void {
  const id = nodeOf(e)
  const dir = DIRECTIONS[e.key]
  const from = id ? heads.get(id) : undefined
  if (!id || !dir) return
  e.preventDefault()
  if (!from) return
  let best: AgentRef | null = null
  let least = Infinity
  for (const [other, p] of heads) {
    if (other === 'you' || other === id) continue
    const dx = p.x - from.x
    const dy = p.y - from.y
    // Путь вдоль стрелки и отклонение от неё. Слишком боковых соседей не берём.
    const ahead = dx * dir[0] + dy * dir[1]
    const aside = Math.abs(dx * dir[1]) + Math.abs(dy * dir[0])
    if (ahead < 4 || aside > ahead * 2.2) continue
    const cost = ahead + aside * 1.6
    if (cost < least) {
      least = cost
      best = other
    }
  }
  if (!best) return
  stop.value = best
  layer?.link(best)?.focus({ preventScroll: true })
}

// ---------- мышь: наведение, поворот, приближение ----------
function hover(id: AgentRef | null): void {
  if (id === hovered) return
  hovered = id
  relabel()
}
function onMove(e: PointerEvent): void {
  // Кнопку отпустили за пределами карты: поворот закончен.
  if (drag && !e.buttons) endDrag()
  if (!drag) {
    hover(nodeOf(e))
    return
  }
  const dx = e.clientX - drag.x
  const dy = e.clientY - drag.y
  if (!drag.going) {
    if (Math.hypot(dx, dy) < 4) return
    drag.going = true
    net.value?.setPointerCapture(e.pointerId)
    net.value?.classList.add('dr')
  }
  camera.yaw = drag.yaw - dx * 0.006
  if (!flat.value) camera.pitch = Math.max(0.16, Math.min(1.1, drag.pitch + dy * 0.004))
  turned.value = true
  wake()
}
function onLeave(): void {
  if (!drag) hover(null)
}
function onDown(e: PointerEvent): void {
  if (e.button === 0) drag = { x: e.clientX, y: e.clientY, yaw: camera.yaw, pitch: camera.pitch, going: false }
}
let swallowClick = false
function endDrag(): void {
  if (drag?.going) {
    // Щелчок, которым кончается поворот, не должен открыть агента под указателем.
    swallowClick = true
    setTimeout(() => (swallowClick = false), 0)
  }
  drag = null
  net.value?.classList.remove('dr')
  wake()
}
function onClickCapture(e: MouseEvent): void {
  if (!swallowClick) return
  swallowClick = false
  e.preventDefault()
  e.stopPropagation()
}
function onWheel(e: WheelEvent): void {
  camera.zoom = Math.max(0.7, Math.min(3, camera.zoom * Math.exp(-e.deltaY * 0.0015)))
  camera.snap = true
  if (camera.zoom !== 1) turned.value = true
  wake()
}
function onFocusIn(e: FocusEvent): void {
  const id = nodeOf(e)
  if (id) hover(id)
}

// ---------- жизнь экрана ----------
function onVisibility(): void {
  if (document.hidden) {
    cancelAnimationFrame(frame)
    frame = 0
    return
  }
  playedAt = 0
  wake()
}
const themeWatch = new MutationObserver(() => {
  colors = null
  wake()
})
const sizeWatch = new ResizeObserver(() => {
  camera.snap = true
  relabel()
})

onMounted(() => {
  if (!box.value || !net.value) return
  layer = new LabelLayer(box.value)
  stage.wake = wake
  stage.clearPulses = () => {
    stage.pulses.length = 0
    layer?.clearTags()
  }
  stage.focusNode = (id) => layer?.link(id)?.focus({ preventScroll: true })
  camera.snap = true
  drawnAt = performance.now()
  draw(drawnAt)
  wake()
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  sizeWatch.observe(net.value)
  document.addEventListener('visibilitychange', onVisibility)
  // Пока шрифт не загружен, подписи другой ширины.
  void document.fonts.ready.then(() => {
    layer?.remeasure()
    wake()
  })
})
onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  frame = 0
  stage.wake = () => {}
  stage.clearPulses()
  layer = null
  themeWatch.disconnect()
  sizeWatch.disconnect()
  document.removeEventListener('visibilitychange', onVisibility)
})
</script>

<template>
  <div
    ref="net"
    class="net"
    @pointermove="onMove"
    @pointerleave="onLeave"
    @pointerdown="onDown"
    @pointerup="endDrag"
    @pointercancel="endDrag"
    @dragstart.prevent
    @click.capture="onClickCapture"
    @wheel.prevent="onWheel"
    @focusin="onFocusIn"
    @focusout="hover(null)"
    @keydown="onKey"
  >
    <canvas id="net" ref="canvas" aria-hidden="true" />
    <!-- Место, видимость и длительность у подписей меняет LabelLayer на каждом кадре. -->
    <div id="nl" ref="box" role="group" aria-label="Агенты на карте">
      <NuxtLink
        v-for="a in agents"
        :key="a.id"
        :to="linksPath(a.id)"
        :data-n3="a.id"
        :tabindex="a.id === tabStop ? 0 : -1"
        :class="{ orch: a.kind === 'orchestrator', sub: a.kind === 'sub', svc: a.kind === 'service' }"
        :aria-label="`${a.name}, ${AGENT_STATE[a.state]}`"
        aria-current-value="true"
      ><span><b>{{ a.name }}</b><em /></span></NuxtLink>
      <span v-for="s in systems" :key="`g-${s.id}`" class="g3" :data-g3="s.id">{{ s.name }}</span>
      <NuxtLink data-y3 to="/decide" aria-label="Требует решения" hidden />
      <NuxtLink class="k3" data-k3 to="/queues" hidden><UiIc name="stop" />Ждут друг друга</NuxtLink>
    </div>
    <ul class="lg">
      <li><i class="hb" />чем выше, тем дольше стоит</li>
      <li><i class="ta1" />говорят</li>
      <li><i class="ta1 no" />спорят</li>
      <li><i class="ta1 yo" />ждёт вас</li>
      <li><i class="ta1 dt" />ждёт коллегу</li>
      <li><i class="ta1 th" />завёл с памятью</li>
      <li><i class="ta1 th dt" />с чистым брифом</li>
    </ul>
  </div>
</template>
