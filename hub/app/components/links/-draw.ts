// Рисование сцены «Связей» на обычном холсте 2D. Подписей здесь нет: они ссылки поверх холста (-labels.ts).
// Имя файла начинается с дефиса, чтобы Nuxt не принял его за компонент.
import type { AgentRef, AgentState } from '#shared/board'
import { FADE_MIN, isShown, pairKey, stands, stateAt, waitTarget } from './-model'
import type { Fight, Moment, NodeId, SceneAgent, StateAt, Talk } from './-model'
import { arcBetween, mastHeight } from './-scene'
import type { Scene, ScreenPoint, Vec, View } from './-scene'

const COLORS = ['bg', 'pane', 'sheet', 'hov', 'ink', 'ink2', 'ink3', 'line', 'line2', 'grid', 'you', 'work', 'talk'] as const
export type Palette = Record<(typeof COLORS)[number], string>

/** Цвета берём из переменных стилей: холст следует за темой. */
export function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement)
  return Object.fromEntries(COLORS.map((k) => [k, css.getPropertyValue(`--${k}`).trim()])) as Palette
}

/** Летящее сообщение. */
export interface Pulse {
  from: NodeId
  to: NodeId
  cls: string
  label: string
  /** Когда вылетело, мс от загрузки страницы. */
  start: number
}
/** Сколько живёт импульс: секунда полёта, потом след и круг у адресата гаснут. */
export const PULSE_MS = 2600
/** Подпись летит только с важными: вопрос, «мешает», возражение, «решил сам». */
const NAMED_PULSES = ['no', 'ask', 'stop', 'as']

/** Головка на экране: по ней ставим ссылку и ищем соседа стрелками. */
export interface Head {
  x: number
  y: number
  r: number
  d: number
}
export interface PulseTag {
  pulse: Pulse
  x: number
  y: number
  opacity: number
}

export interface FrameInput {
  scene: Scene
  view: View
  width: number
  height: number
  colors: Palette
  plan: number
  moment: Moment
  agents: SceneAgent[]
  talks: Talk[]
  fights: Fight[]
  /** Участники кругов взаимного ожидания. */
  knot: Set<AgentRef>
  /** Кого подсветить вместе с его связями. */
  focus: AgentRef | null
  /** Высоты мачт в прошлом кадре: мачта растёт и падает плавно. */
  heights: Map<AgentRef, number>
  pulses: Pulse[]
  moving: boolean
  now: number
}
export interface FrameResult {
  heads: Map<NodeId, Head>
  states: Map<AgentRef, StateAt>
  /** Подсвеченный и все, с кем он связан. null — подсветки нет. */
  near: Set<NodeId> | null
  tags: PulseTag[]
  /** Мачты ещё не доехали до своей высоты. */
  growing: boolean
}

const mix = (a: string, b: string, t: number): string => `color-mix(in srgb,${a} ${Math.round((1 - t) * 100)}%,${b})`

/** Знак состояния: тот же, что у лампочки на остальных экранах. */
function drawLamp(g: CanvasRenderingContext2D, kind: AgentState, x: number, y: number, r: number, color: string): void {
  g.fillStyle = color
  g.strokeStyle = color
  g.lineWidth = Math.max(1.6, r * 0.28)
  g.beginPath()
  if (kind === 'work') {
    g.arc(x, y, r * 0.68, 0, 7)
    g.fill()
  } else if (kind === 'you') {
    g.moveTo(x, y - r * 0.86)
    g.lineTo(x + r * 0.86, y)
    g.lineTo(x, y + r * 0.86)
    g.lineTo(x - r * 0.86, y)
    g.fill()
  } else if (kind === 'mute') {
    g.arc(x, y, r * 0.58, 0, 7)
    g.stroke()
  } else if (kind === 'queue') {
    for (const o of [-0.5, 0, 0.5]) g.rect(x + o * r - r * 0.13, y - r * 0.6, r * 0.26, r * 1.2)
    g.fill()
  } else if (kind === 'wait') {
    // Косая штриховка в квадрате.
    const q = r * 0.62
    g.save()
    g.rect(x - q, y - q, q * 2, q * 2)
    g.clip()
    g.beginPath()
    g.lineWidth = Math.max(1.3, r * 0.22)
    for (let i = -3; i <= 3; i++) {
      const o = i * r * 0.46
      g.moveTo(x + o - q, y + q)
      g.lineTo(x + o + q, y - q)
    }
    g.stroke()
    g.restore()
  } else {
    g.rect(x - r * 0.5, y - r * 0.13, r, r * 0.26)
    g.fill()
  }
}

export function drawFrame(g: CanvasRenderingContext2D, f: FrameInput): FrameResult {
  const { scene, view, colors: C, plan, moment, heights } = f
  const { t } = moment
  const P = view.project
  /** Доля объёма: в плоском виде все высоты сходятся к нулю. */
  const rise = 1 - plan

  g.clearRect(0, 0, f.width, f.height)
  g.lineCap = 'round'
  g.lineJoin = 'round'

  // ---------- кто виден и на какой высоте ----------
  const shown: Array<{ a: SceneAgent; z: StateAt; base: Vec; head: Vec }> = []
  const states = new Map<AgentRef, StateAt>()
  let growing = false
  for (const a of f.agents) {
    const z = stateAt(a, moment)
    const place = scene.places.get(a.id)
    if (!z || !place || !isShown(a, moment)) continue
    const goal = stands(z.kind) ? mastHeight(scene, t - z.since) : 0
    const was = heights.get(a.id)
    const h = was === undefined || !f.moving ? goal : was + (goal - was) * 0.16
    if (Math.abs(h - goal) > 0.4) growing = true
    heights.set(a.id, h)
    states.set(a.id, z)
    const lift = place.lift * rise
    shown.push({ a, z, base: [place.x, lift, place.z], head: [place.x, lift + (h + (a.kind === 'sub' ? 9 : 16)) * rise, place.z] })
  }
  const byId = new Map(shown.map((n) => [n.a.id, n]))
  const ownerAt: Vec = [0, scene.owner * rise, 0]
  const headOf = (id: NodeId): Vec | undefined => (id === 'you' ? ownerAt : byId.get(id)?.head)

  // ---------- связи ----------
  /** Разговоры за последний час: пара → сколько сообщений. С владельцем говорят импульсы, дугу к нему не рисуем. */
  const pairs = new Map<string, { a: AgentRef; b: AgentRef; count: number; fight: boolean }>()
  const pairOf = (x: AgentRef, y: AgentRef) => {
    const key = pairKey(x, y)
    const found = pairs.get(key)
    if (found) return found
    const made = { a: x, b: y, count: 0, fight: false }
    pairs.set(key, made)
    return made
  }
  for (const m of f.talks) {
    if (m.at > t || m.at <= t - 60 || m.from === 'you' || m.to === 'you' || !byId.has(m.from) || !byId.has(m.to)) continue
    pairOf(m.from, m.to).count++
  }
  // Спор, который ещё идёт, остаётся синей дугой, даже если за час никто не писал.
  for (const x of f.fights) {
    const [a, b] = x.pair.split('|')
    if (x.from > t || x.to <= t || !a || !b || !byId.has(a) || !byId.has(b)) continue
    const p = pairOf(a, b)
    p.fight = true
    p.count = Math.max(1, p.count)
  }
  const waits = shown.flatMap(({ a, z }) => {
    const to = waitTarget(a, z, moment)
    return to && (to === 'you' || byId.has(to)) ? [{ a, to }] : []
  })

  // ---------- что подсветить ----------
  const focus = f.focus && byId.has(f.focus) ? f.focus : null
  const near = focus ? new Set<NodeId>([focus]) : null
  if (near) {
    const link = (a: NodeId, b: NodeId): void => {
      if (a === focus) near.add(b)
      if (b === focus) near.add(a)
    }
    for (const p of pairs.values()) link(p.a, p.b)
    for (const w of waits) link(w.a.id, w.to)
    for (const { a } of shown) if (a.parent) link(a.id, a.parent)
  }
  const isNear = (id: NodeId): boolean => !near || near.has(id)
  const isLinkNear = (a: NodeId, b: NodeId): boolean => !near || a === focus || b === focus
  /** Дальние узлы чуть бледнее ближних. */
  const haze = (d: number): number => Math.max(0, Math.min(0.42, ((scene.radius - d) / (scene.radius * 2)) * 0.42))
  /** Закончивший гаснет за два часа. */
  const fade = (z: StateAt, floor: number): number => (z.kind === 'end' ? Math.max(floor, 1 - (t - z.since) / FADE_MIN) : 1)

  const trace = (q: (u: number) => ScreenPoint, steps = 26, from = 0, to = 1): void => {
    g.beginPath()
    for (let i = 0; i <= steps; i++) {
      const p = q(from + ((to - from) * i) / steps)
      if (i) g.lineTo(p.x, p.y)
      else g.moveTo(p.x, p.y)
    }
  }
  const circle = (x: number, z: number, r: number, y = 0): void =>
    trace((u) => P([x + Math.cos(u * Math.PI * 2) * r, y, z + Math.sin(u * Math.PI * 2) * r]), 56)

  // ---------- диски, дальние раньше ближних ----------
  const discs = [...scene.discs].sort((a, b) => P([a.x, 0, a.z]).d - P([b.x, 0, b.z]).d)
  for (const q of discs) {
    circle(q.x, q.z, q.r, -13)
    g.fillStyle = mix(C.line, C.ink3, 0.22)
    g.fill()
    circle(q.x, q.z, q.r)
    g.fillStyle = C.sheet
    g.fill()
    g.strokeStyle = C.line
    g.lineWidth = 1
    g.stroke()
    // Ступень под оркестратором и лидами: стенка из слоёв, сверху площадка. В виде сверху она сходит на нет.
    const up = q.lift * rise
    if (q.step && up > 0.5) {
      g.fillStyle = mix(C.line, C.ink3, 0.22)
      for (let y = 0; y < up; y += 3) {
        circle(q.x, q.z, q.step, y)
        g.fill()
      }
      circle(q.x, q.z, q.step, up)
      g.fillStyle = C.sheet
      g.fill()
      g.stroke()
    } else if (q.step) {
      circle(q.x, q.z, q.step)
      g.stroke()
    }
    g.strokeStyle = C.line2
    if (q.r1) {
      circle(q.x, q.z, q.r1, q.step ? up : 0)
      g.stroke()
    }
    if (q.r2) {
      circle(q.x, q.z, q.r2)
      g.stroke()
    }
  }

  // ---------- шкала: сколько стоит ----------
  if (plan < 0.98) {
    g.globalAlpha = rise * (near ? 0.5 : 1)
    const a = P([0, 0, 0])
    const b = P([0, scene.owner, 0])
    g.strokeStyle = C.ink3
    g.lineWidth = 1
    g.beginPath()
    g.moveTo(a.x, a.y)
    g.lineTo(b.x, b.y)
    g.stroke()
    g.fillStyle = C.ink2
    g.font = '13px PTN,sans-serif'
    g.textBaseline = 'middle'
    for (const hours of [1, 2, 4]) {
      const p = P([0, mastHeight(scene, hours * 60), 0])
      g.beginPath()
      g.moveTo(p.x - 5, p.y)
      g.lineTo(p.x + 5, p.y)
      g.stroke()
      g.fillText(`${hours} ч`, p.x + 9, p.y)
    }
    g.globalAlpha = 1
  }

  // ---------- родство лежит на диске: сплошное с памятью родителя, пунктир с чистым брифом ----------
  for (const { a, z, base } of shown) {
    const parent = a.parent ? byId.get(a.parent) : undefined
    if (!parent) continue
    // Служебная сессия — не часть команды: её родство видно, только когда смотрят на неё саму.
    if (a.kind === 'service' && focus !== a.id) continue
    const from = P(parent.base)
    const to = P(base)
    // Родство спокойнее переписки: в полный голос оно видно, только когда смотрят на самого агента.
    g.globalAlpha = (near ? (isLinkNear(parent.a.id, a.id) ? 1 : 0.22) : 0.75) * fade(z, 0.2)
    g.strokeStyle = C.ink3
    g.lineWidth = a.kind === 'sub' ? 1.2 : 1.4
    g.setLineDash(a.inherit === 'fork' ? [] : [1, 4.5])
    g.beginPath()
    g.moveTo(from.x, from.y)
    g.lineTo(to.x, to.y)
    g.stroke()
  }
  g.setLineDash([])

  // ---------- разговоры: толщина по числу сообщений за час, спор синий ----------
  const crowded = shown.length > 40
  for (const p of pairs.values()) {
    const from = headOf(p.a)
    const to = headOf(p.b)
    if (!from || !to) continue
    g.globalAlpha = near ? (isLinkNear(p.a, p.b) ? 1 : 0.08) : p.fight ? 1 : crowded ? 0.4 : 0.72
    g.strokeStyle = p.fight ? C.talk : C.ink2
    g.lineWidth = Math.min(6, 0.9 + p.count * 0.8)
    trace(arcBetween(view, from, to, plan, 0.3))
    g.stroke()
  }

  // ---------- ожидание: пунктир к тому, кого ждут; оранжевый, если цепочка кончается на владельце ----------
  for (const { a, to } of waits) {
    const x = headOf(a.id)
    const y = headOf(to)
    if (!x || !y) continue
    const toOwner = to === 'you'
    const ringed = f.knot.has(a.id) && !toOwner && f.knot.has(to)
    const q = arcBetween(view, x, y, plan, toOwner ? 0 : ringed ? 0.12 : 0.16, ringed ? 26 : 0)
    g.globalAlpha = isLinkNear(a.id, to) ? 1 : 0.12
    g.strokeStyle = ringed ? C.ink : toOwner || a.endsAtOwner ? C.you : C.ink2
    g.lineWidth = ringed ? 3.4 : toOwner || a.endsAtOwner ? 2.2 : 1.8
    g.setLineDash(ringed || toOwner ? [] : [1.5, 5.5])
    trace(q)
    g.stroke()
    g.setLineDash([])
    if (toOwner) continue
    // Стрелка смотрит вдоль дуги: направление берём по двум близким точкам. В круге она посередине, чтобы встречные не спорили.
    const tip = q(ringed ? 0.6 : 0.86)
    const tail = q(ringed ? 0.55 : 0.8)
    const an = Math.atan2(tip.y - tail.y, tip.x - tail.x)
    const r = ringed ? 9 : 6
    g.fillStyle = g.strokeStyle
    g.beginPath()
    g.moveTo(tip.x + Math.cos(an) * r * 0.6, tip.y + Math.sin(an) * r * 0.6)
    g.lineTo(tip.x - Math.cos(an - 0.55) * r, tip.y - Math.sin(an - 0.55) * r)
    g.lineTo(tip.x - Math.cos(an + 0.55) * r, tip.y - Math.sin(an + 0.55) * r)
    g.fill()
  }

  // ---------- мачты и головки, дальние раньше ближних ----------
  const heads = new Map<NodeId, Head>()
  const order = shown.map((n) => ({ ...n, b: P(n.base), p: P(n.head) })).sort((x, y) => x.p.d - y.p.d)
  for (const { a, z, b, p } of order) {
    const sub = a.kind === 'sub' || a.kind === 'service'
    const chief = a.kind === 'orchestrator'
    const r = Math.min(sub ? 9 : chief ? 20 : 15, Math.max(sub ? 4.6 : chief ? 10 : 7.5, (sub ? 7 : chief ? 15 : 11) * p.k))
    const fog = haze(p.d)
    // Служебная сессия приглушена, пока с ней всё в порядке.
    const quiet = a.kind === 'service' && !near && !stands(z.kind) ? 0.6 : 1
    const alpha = (isNear(a.id) ? 1 : 0.2) * fade(z, 0.25) * quiet

    // Тень на диске: по ней видно, где агент стоит.
    g.globalAlpha = alpha * 0.13
    g.fillStyle = C.ink
    g.beginPath()
    g.ellipse(b.x, b.y, r * 1.05, Math.max(1, r * 1.05 * view.tilt), 0, 0, 7)
    g.fill()

    g.globalAlpha = alpha
    const tone = f.knot.has(a.id) ? C.ink : z.kind === 'you' ? C.you : z.kind === 'work' ? C.work : C.ink2
    const color = mix(tone, C.bg, fog)
    if (plan < 0.97) {
      g.strokeStyle = stands(z.kind) ? color : mix(C.ink3, C.bg, fog)
      g.lineWidth = stands(z.kind) ? Math.max(2, 3.4 * p.k) : 1.2
      g.beginPath()
      g.moveTo(b.x, b.y)
      g.lineTo(p.x, p.y + r * 0.8)
      g.stroke()
    }
    const picked = f.focus === a.id
    g.beginPath()
    g.arc(p.x, p.y, r + 2.5, 0, 7)
    g.fillStyle = C.sheet
    g.fill()
    g.strokeStyle = picked ? C.ink : mix(chief ? C.ink2 : C.line, C.bg, fog * 0.5)
    g.lineWidth = picked ? 2.4 : chief ? 2 : 1.2
    g.stroke()
    drawLamp(g, z.kind, p.x, p.y, r, color)
    heads.set(a.id, { x: p.x, y: p.y, r: r + 3, d: p.d })
  }

  // ---------- владелец ----------
  const Y = P(ownerAt)
  const awaited = shown.some((n) => n.z.kind === 'you')
  if (plan < 0.5 || awaited || near?.has('you')) {
    const r = Math.min(23, Math.max(13, 17 * Y.k))
    g.globalAlpha = (isNear('you') ? 1 : 0.35) * (plan > 0.5 && plan < 0.98 ? 0.5 : 1)
    g.beginPath()
    g.roundRect(Y.x - r, Y.y - r * 0.8, r * 2, r * 1.6, 5)
    g.fillStyle = awaited ? C.you : C.ink2
    g.fill()
    g.fillStyle = C.sheet
    g.font = `700 ${Math.round(r * 0.92)}px PTS,sans-serif`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('Вы', Y.x, Y.y + 1)
    g.textAlign = 'left'
    heads.set('you', { x: Y.x, y: Y.y, r: r + 2, d: Y.d })
  }

  // ---------- сообщение летит от отправителя к адресату; без движения дуга просто загорается ----------
  const tags: PulseTag[] = []
  for (const pulse of f.pulses) {
    const from = headOf(pulse.from)
    const to = headOf(pulse.to)
    if (!from || !to) continue
    const q = arcBetween(view, from, to, plan, pulse.from === 'you' || pulse.to === 'you' ? 0 : 0.3)
    const e = (f.now - pulse.start) / 1000
    const color = pulse.cls === 'no' ? C.talk : pulse.to === 'you' ? C.you : C.ink
    const alpha = isLinkNear(pulse.from, pulse.to) ? 1 : 0.25
    g.strokeStyle = color
    g.lineWidth = 3
    if (f.moving) {
      const u = Math.min(1, Math.max(0, e))
      // Разгон и торможение: квадратичная кривая в обе стороны.
      const v = u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u)
      g.globalAlpha = alpha * (e < 1 ? 0.9 : Math.max(0, 0.9 - (e - 1) * 1.6))
      trace(q, 20, Math.max(0, v - 0.32), v)
      g.stroke()
      if (e < 1) {
        const d = q(v)
        g.fillStyle = color
        g.beginPath()
        g.arc(d.x, d.y, 5.5, 0, 7)
        g.fill()
      } else {
        const d = q(1)
        const spread = Math.min(1, (e - 1) / 0.6)
        g.globalAlpha = alpha * (1 - spread)
        g.lineWidth = 2
        g.beginPath()
        g.arc(d.x, d.y, 12 + spread * 16, 0, 7)
        g.stroke()
      }
    } else {
      g.globalAlpha = alpha
      trace(q)
      g.stroke()
    }
    if (NAMED_PULSES.includes(pulse.cls)) {
      const m = q(0.5)
      tags.push({ pulse, x: m.x, y: m.y - 14, opacity: alpha * Math.max(0, Math.min(1, e * 6, (2.4 - e) * 3)) })
    }
  }
  g.globalAlpha = 1

  return { heads, states, near, tags, growing }
}
