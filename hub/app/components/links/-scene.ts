// Расчёт сцены «Связей»: места на дисках, камера и проекция. Ни холста, ни DOM здесь нет.
// Плоскость диска — кто кого завёл. Высота — сколько агент стоит. Дуги над диском — кто с кем говорит.
// Имя файла начинается с дефиса, чтобы Nuxt не принял его за компонент.
import type { AgentRef } from '#shared/board'
import { FADE_MIN, type SceneAgent } from './-model'

export type Vec = readonly [x: number, y: number, z: number]
export interface ScreenPoint {
  x: number
  y: number
  /** Сколько пикселей в единице сцены на этой глубине. */
  k: number
  /** Близость к зрителю: больше — ближе. */
  d: number
}

/** Диск одной системы. */
export interface Disc {
  system: string
  name: string
  x: number
  z: number
  /** Радиусы диска, внутреннего и внешнего колец. Внешнего нет — 0. */
  r: number
  r1: number
  r2: number
  /** Ступень под оркестратором и лидами: её радиус и высота. Лидов нет — 0. */
  step: number
  lift: number
}
export interface Place {
  x: number
  z: number
  /** Высота основания: на ступени стоят оркестратор, лиды и те, кто работает без лида. */
  lift: number
  /** Угол на кольце: помощников ставим наружу от родителя. */
  angle: number
}
export interface Scene {
  discs: Disc[]
  places: Map<AgentRef, Place>
  radius: number
  /** Высота самой длинной мачты и высота, на которой висит «Вы». */
  mast: number
  owner: number
}

const TURN = Math.PI * 2
/** Первое место на кольце. */
const START = -Math.PI / 2 + 0.25
/** Больше стольких агентов в одно кольцо не помещается. */
const RING_LIMIT = 16
/** Помощников вокруг родителя в одном ряду: шаг .95 радиана, седьмой встал бы на первого. */
const SUBS_IN_ROW = 6
/** Между кольцом лидов и кольцом исполнителей. */
const RING_GAP = 104
/** Между соседями на внешнем кольце: обычно и когда в секторе тесно. */
const SEAT = 82
const TIGHT_SEAT = 62
/** Ближе этого агенты без лида к соседям по внутреннему кольцу не встают. */
const LOOSE_SEAT = 56
/** Служебные стоят у самого края диска, плотнее остальных. */
const SERVICE_EDGE = 20
const SERVICE_SEAT = 44
/** Ступень, на которой стоят оркестратор и лиды: высота и запас от кольца лидов до её края. */
const STEP_LIFT = 38
const STEP_EDGE = 46

/** Места по обе стороны от середины: +½, −½, +1½, −1½… Новый сосед прежних не сдвигает. */
const seat = (slot: number): number => (slot % 2 ? -1 : 1) * (Math.floor(slot / 2) + 0.5)

/** Место в промежутке между лидами: ½, ¼, ¾, ⅛… Каждый новый делит свободное место, прежние не двигаются. */
function shareOf(n: number): number {
  let share = 0
  let step = 0.5
  for (let i = n + 1; i > 0; i = Math.floor(i / 2)) {
    share += (i % 2) * step
    step /= 2
  }
  return share
}

/** Лид, в чьей группе работает исполнитель: родитель или родитель родителя. null — группы нет. */
function leadOf(a: SceneAgent, byId: Map<AgentRef, SceneAgent>): AgentRef | null {
  const seen = new Set<AgentRef>()
  for (let id = a.parent; id && !seen.has(id); id = byId.get(id)?.parent ?? null) {
    seen.add(id)
    if (byId.get(id)?.kind === 'lead') return id
  }
  return null
}

interface Rings {
  r1: number
  r2: number
  /** Угол и радиус каждого агента команды, кроме оркестратора и помощников. */
  spots: Array<{ id: AgentRef; angle: number; r: number }>
  /** Угол промежутка, в котором у края диска стоят служебные. */
  aside: number
}

/** Команда без лидов: все на одном кольце в порядке появления, больше шестнадцати — на двух. */
function plainRings(crew: SceneAgent[]): Rings {
  const two = crew.length > RING_LIMIT
  const inner = two ? Math.round(crew.length * 0.36) : crew.length
  // Радиус растёт вместе с числом мест, чтобы соседние головки не касались.
  const r1 = Math.max(108, inner * 17)
  const r2 = two ? Math.max(r1 + RING_GAP, (crew.length - inner) * 15.5) : 0
  const spots = crew.map((a, j) => {
    const isInner = j < inner
    const count = isInner ? inner : crew.length - inner
    // Внешнее кольцо сдвинуто на полшага, чтобы не вставать в затылок внутреннему.
    return { id: a.id, angle: ((isInner ? j : j - inner + 0.5) / count) * TURN + START, r: isInner ? r1 : r2 }
  })
  return { r1, r2, spots, aside: START - Math.PI / Math.max(1, inner) }
}

/**
 * Команда с лидами. Лиды делят круг поровну и стоят на внутреннем кольце, исполнители — на внешнем,
 * в секторе своего лида. Кто работает без лида, встаёт на внутреннее кольцо между лидами.
 * Новый исполнитель лидов не двигает: их места зависят только от числа лидов.
 */
function teamRings(crew: SceneAgent[], leads: SceneAgent[]): Rings {
  const byId = new Map(crew.map((a) => [a.id, a]))
  // Лид, пришедший на смену погасшему, занимает его сектор.
  const sectorOf = slotsOf(leads)
  const sectors = Math.max(...sectorOf.values()) + 1
  const groups = Array.from({ length: sectors }, (): SceneAgent[] => [])
  const loose: SceneAgent[] = []
  for (const a of crew) {
    if (a.kind === 'lead') continue
    const lead = leadOf(a, byId)
    const group = lead ? groups[sectorOf.get(lead) ?? -1] : undefined
    ;(group ?? loose).push(a)
  }
  const gap = TURN / sectors
  const angleOf = (j: number): number => START + j * gap

  const looseAt = [...slotsOf(loose)].map(([id, slot]) => ({ id, after: slot % sectors, share: shareOf(Math.floor(slot / sectors)) }))
  const narrow = Math.min(1, ...looseAt.map((x) => Math.min(x.share, 1 - x.share)))
  const r1 = Math.max(108, sectors * 17, LOOSE_SEAT / (gap * narrow))

  const slots = groups.map(slotsOf)
  /** Мест в самой большой группе, с округлением до пары. */
  const most = Math.max(0, ...slots.map((m) => 2 * Math.ceil((Math.max(-1, ...m.values()) + 1) / 2)))
  // Полместа по краям сектора остаётся пустым, чтобы соседние группы не сливались.
  const sector = Math.min(gap, Math.PI)
  const r2 = most ? Math.max(r1 + RING_GAP, ((most + 1) * TIGHT_SEAT) / sector) : 0
  const step = Math.min(SEAT / r2, sector / (most + 1))

  const spots = [
    ...[...sectorOf].map(([id, j]) => ({ id, angle: angleOf(j), r: r1 })),
    ...looseAt.map((x) => ({ id: x.id, angle: angleOf(x.after + x.share), r: r1 })),
    ...slots.flatMap((m, j) => [...m].map(([id, slot]) => ({ id, angle: angleOf(j) + seat(slot) * step, r: r2 }))),
  ]
  return { r1, r2, spots, aside: START - gap / 2 }
}

/**
 * Места помощников одного родителя и всех, кто встаёт по порядку появления: новый занимает место, которое освободил погасший.
 * Поэтому помощник не прыгает по карте, а за день их ряд не растёт без конца.
 */
function slotsOf(subs: SceneAgent[]): Map<AgentRef, number> {
  const freeAt: number[] = []
  const out = new Map<AgentRef, number>()
  for (const s of subs) {
    const free = freeAt.findIndex((t) => t <= s.born)
    const slot = free < 0 ? freeAt.length : free
    freeAt[slot] = s.ended === null ? Infinity : s.ended + FADE_MIN
    out.set(s.id, slot)
  }
  return out
}

/** Места постоянные: порядок по кругу — порядок появления, у исполнителей — внутри группы своего лида. */
export function layoutScene(agents: SceneAgent[], systems: Array<{ id: string; name: string }>): Scene {
  const sorted = [...agents].sort((a, b) => a.born - b.born)
  const groups = systems
    .map((s) => {
      const all = sorted.filter((a) => a.system === s.id)
      // Второй оркестратор той же системы, если он есть, встаёт на кольцо наравне с остальными.
      const center = all.find((a) => a.kind === 'orchestrator' && a.state !== 'end') ?? all.find((a) => a.kind === 'orchestrator')
      // Служебные сессии — не команда: им отведено место у края диска.
      const service = all.filter((a) => a !== center && a.kind === 'service')
      const crew = all.filter((a) => a !== center && a.kind !== 'sub' && a.kind !== 'service')
      const leads = crew.filter((a) => a.kind === 'lead')
      const rings = leads.length ? teamRings(crew, leads) : plainRings(crew)
      return { s, all, center, service, leads, ...rings, r: (rings.r2 || rings.r1) + 64 }
    })
    .filter((g) => g.all.length)

  // Диски стоят по кругу, каждый занимает долю по своему радиусу. Раздвигаем, пока они не перестанут пересекаться.
  const sum = groups.reduce((n, g) => n + g.r, 0)
  const centers = (gap: number) => {
    let passed = 0
    return groups.map((g) => {
      const th = ((passed + g.r / 2) / sum) * TURN
      passed += g.r
      const q = groups.length > 1 ? g.r + gap : 0
      return { x: Math.cos(th) * q, z: Math.sin(th) * q, r: g.r }
    })
  }
  let gap = 20
  let spots = centers(gap)
  while (spots.some((a, i) => spots.some((b, j) => j > i && Math.hypot(a.x - b.x, a.z - b.z) < a.r + b.r + 26))) {
    gap += 8
    spots = centers(gap)
  }

  const places = new Map<AgentRef, Place>()
  const discs = groups.map((g, i): Disc => {
    const { x, z } = spots[i] ?? { x: 0, z: 0 }
    // Ступень есть только у команды с лидами: без них поднимать некого, и диск остаётся плоским.
    const lift = g.leads.length ? STEP_LIFT : 0
    if (g.center) places.set(g.center.id, { x, z, angle: 0, lift })
    const put = (id: AgentRef, angle: number, r: number, up: number): void => {
      places.set(id, { x: x + Math.cos(angle) * r, z: z + Math.sin(angle) * r, angle, lift: up })
    }
    for (const p of g.spots) put(p.id, p.angle, p.r, p.r === g.r1 ? lift : 0)
    const edge = g.r - SERVICE_EDGE
    for (const [id, slot] of slotsOf(g.service)) put(id, g.aside + (seat(slot) * SERVICE_SEAT) / edge, edge, 0)
    const subs = g.all.filter((a) => a.kind === 'sub')
    for (const parent of new Set(subs.map((a) => a.parent))) {
      const p = (parent && places.get(parent)) || { x, z, angle: 0, lift }
      const slots = slotsOf(subs.filter((a) => a.parent === parent))
      const total = Math.max(...slots.values()) + 1
      for (const [id, slot] of slots) {
        const row = Math.floor(slot / SUBS_IN_ROW)
        const inRow = Math.min(SUBS_IN_ROW, total - row * SUBS_IN_ROW)
        const angle = p.angle + ((slot % SUBS_IN_ROW) - (inRow - 1) / 2) * 0.95
        const r = 40 + row * 24
        places.set(id, { x: p.x + Math.cos(angle) * r, z: p.z + Math.sin(angle) * r, angle, lift: p.lift })
      }
    }
    return { system: g.s.id, name: g.s.name, x, z, r: g.r, r1: g.r1, r2: g.r2, step: lift ? g.r1 + STEP_EDGE : 0, lift }
  })

  const radius = Math.max(160, ...discs.map((d) => Math.hypot(d.x, d.z) + d.r))
  const mast = Math.min(340, Math.max(215, radius * 0.78))
  const top = Math.max(0, ...discs.map((d) => d.lift))
  return { discs, places, radius, mast, owner: top + mast + Math.min(90, Math.max(62, radius * 0.17)) }
}

/** Высота мачты. Шкала корневая: первые минуты заметнее, а после четырёх часов мачта не растёт. */
export const mastHeight = (scene: Scene, minutes: number): number => scene.mast * Math.sqrt(Math.min(1, Math.max(0, minutes) / 240))

// ---------- камера ----------

interface Fit {
  f: number
  ox: number
  oy: number
}
export interface Camera {
  yaw: number
  pitch: number
  zoom: number
  /** 0 — объём, 1 — вид сверху; между ними переход. */
  plan: number
  /** Время покачивания, мс. */
  phase: number
  fit: Fit | null
  /** Подогнать под окно сразу, без плавного доезда. */
  snap: boolean
}

export const HOME = { yaw: -0.72, pitch: 0.5, zoom: 1 } as const
/** Почти отвесный взгляд, радианы. Ровно сверху диски теряли бы толщину и порядок. */
const TOP_PITCH = 1.45

export interface View {
  project: (p: Vec) => ScreenPoint
  /** Синус наклона: во столько раз сплюснут круг, лежащий на диске. */
  tilt: number
  /** Картинка ещё доезжает до места. */
  settling: boolean
}

/** Ставит камеру так, чтобы все диски и «Вы» поместились в окно, и возвращает готовую проекцию. */
export function aim(camera: Camera, scene: Scene, width: number, height: number): View {
  // Покачивание: ±0,13 радиана, в плоском виде его нет.
  const yaw = camera.yaw + Math.sin(camera.phase / 5200) * 0.13 * (1 - camera.plan)
  const pitch = camera.pitch + (TOP_PITCH - camera.pitch) * camera.plan
  const cy = Math.cos(yaw)
  const sy = Math.sin(yaw)
  const cp = Math.cos(pitch)
  const sp = Math.sin(pitch)
  const distance = scene.radius * 4.2 + 300

  // Поворот вокруг вертикали, наклон и деление на расстояние до глаза.
  const projectWith =
    (fit: Fit) =>
    ([x, y, z]: Vec): ScreenPoint => {
      const across = x * cy - z * sy
      const along = x * sy + z * cy
      const d = along * cp + y * sp
      const k = fit.f / (distance - d)
      return { x: fit.ox + across * k, y: fit.oy - (y * cp - along * sp) * k, k, d }
    }

  // Сначала меряем сцену без масштаба, потом вписываем её в окно с полями.
  const raw = projectWith({ f: 1, ox: 0, oy: 0 })
  const seen: ScreenPoint[] = scene.discs.flatMap((g) =>
    Array.from({ length: 16 }, (_, i) => raw([g.x + Math.cos((i * Math.PI) / 8) * g.r, 0, g.z + Math.sin((i * Math.PI) / 8) * g.r])),
  )
  if (camera.plan < 0.5) seen.push(raw([0, scene.owner + 24, 0]))
  const left = Math.min(...seen.map((p) => p.x))
  const right = Math.max(...seen.map((p) => p.x))
  const top = Math.min(...seen.map((p) => p.y))
  const bottom = Math.max(...seen.map((p) => p.y))
  const side = Math.min(56, width * 0.05)
  const above = 10
  const below = 30
  const f = Math.max(1, Math.min((width - side * 2) / (right - left), (height - above - below) / (bottom - top))) * camera.zoom
  const goal: Fit = { f, ox: width / 2 - ((left + right) / 2) * f, oy: above + (height - above - below) / 2 - ((top + bottom) / 2) * f }

  // Подгонка едет плавно, а не дёргается вслед за поворотом.
  const was = camera.fit
  const e = !was || camera.snap ? 1 : 0.12
  const fit: Fit = was ? { f: was.f + (goal.f - was.f) * e, ox: was.ox + (goal.ox - was.ox) * e, oy: was.oy + (goal.oy - was.oy) * e } : goal
  camera.fit = fit
  camera.snap = false
  const settling = Math.abs(goal.ox - fit.ox) > 0.5 || Math.abs(goal.oy - fit.oy) > 0.5 || Math.abs(goal.f / fit.f - 1) > 0.002
  return { project: projectWith(fit), tilt: sp, settling }
}

/**
 * Дуга между двумя точками: чем дальше собеседники, тем выше. В плоском виде высоты нет, и дуга
 * выгибается вбок. side — добавочный сдвиг вбок, чтобы встречные стрелки круга не слились.
 * Возвращает точку экрана для доли пути от 0 до 1.
 */
export function arcBetween(view: View, a: Vec, b: Vec, plan: number, up: number, side = 0): (u: number) => ScreenPoint {
  const dx = b[0] - a[0]
  const dz = b[2] - a[2]
  const d = Math.hypot(dx, dz)
  const n = d || 1
  const o = side + plan * d * 0.16
  // Опорная точка квадратичной кривой Безье: середина, поднятая вверх и сдвинутая по нормали.
  const m: Vec = [(a[0] + b[0]) / 2 - (dz / n) * o, (a[1] + b[1]) / 2 + (up * d + 14) * (1 - plan), (a[2] + b[2]) / 2 + (dx / n) * o]
  return (u) => {
    const v = 1 - u
    const at = (i: 0 | 1 | 2): number => a[i] * v * v + 2 * m[i] * u * v + b[i] * u * u
    return view.project([at(0), at(1), at(2)])
  }
}
