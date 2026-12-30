// Подписи поверх холста: ставит готовые ссылки к головкам так, чтобы имена не наезжали друг на друга.
// Сами ссылки рисует Map.vue. Здесь меняются только их место, видимость и длительность: это происходит
// на каждом кадре, и гонять ради этого шаблон Vue незачем.
// Имя файла начинается с дефиса, чтобы Nuxt не принял его за компонент.
import type { AgentRef } from '#shared/board'
import { AGENT_STATE, dur } from '~/utils/format'
import type { FrameResult, Head, Pulse } from './-draw'
import { type Moment, type NodeId, type SceneAgent, stands } from './-model'
import type { Scene, View } from './-scene'

/** Прямоугольник на экране: левый, верхний, правый, нижний край и чья это головка. */
interface Box {
  left: number
  top: number
  right: number
  bottom: number
  owner?: NodeId
}
interface Label {
  link: HTMLElement
  text: HTMLElement
  time: HTMLElement
  shownTime: string | null
  /** Размер подписи. 0 — надо померить заново. */
  width: number
  height: number
  /** С какой стороны головки подпись стояла в прошлый раз. */
  side: string | null
  shift: [number, number] | null
  on: boolean
}

export interface LabelsInput {
  frame: FrameResult
  scene: Scene
  view: View
  agents: Map<AgentRef, SceneAgent>
  moment: Moment
  knot: Set<AgentRef>
  selected: AgentRef | null
  hovered: AgentRef | null
  width: number
  height: number
  now: number
}

/** Места подписей пересчитываем не чаще, чем раз в столько миллисекунд, иначе они мельтешат. */
const RELABEL_MS = 220
const KNOT_HEIGHT = 30

const move = (el: HTMLElement, x: number, y: number, extra = ''): void => {
  el.style.transform = `translate(${x}px,${y}px)${extra}`
}
const overlaps = (a: Box, b: Box, gap: number): boolean =>
  a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap

export class LabelLayer {
  private labels = new Map<AgentRef, Label>()
  private widths = new Map<HTMLElement, number>()
  private tags = new Map<Pulse, HTMLElement>()
  private knotShift: [number, number] | null = null
  private placedAt = 0
  private stale = true

  constructor(private box: HTMLElement) {}

  /** Пересчитать места подписей в ближайшем кадре. */
  refresh(): void {
    this.stale = true
  }

  /** Загрузились шрифты или сменились имена: размеры подписей больше не верны. */
  remeasure(): void {
    for (const l of this.labels.values()) l.width = 0
    this.widths.clear()
    this.stale = true
  }

  clearTags(): void {
    for (const el of this.tags.values()) el.remove()
    this.tags.clear()
  }

  link(id: AgentRef): HTMLElement | null {
    return this.box.querySelector<HTMLElement>(`[data-n3="${CSS.escape(id)}"]`)
  }

  place(input: LabelsInput): void {
    const full = input.now - this.placedAt > RELABEL_MS || this.stale
    if (full) {
      this.placedAt = input.now
      this.stale = false
    }
    const { heads } = input.frame
    const taken: Box[] = [...heads].map(([owner, p]) => ({ left: p.x - p.r, top: p.y - p.r, right: p.x + p.r, bottom: p.y + p.r, owner }))
    this.placeDiscs(input, taken)
    this.placeKnot(input, taken, full)
    this.placeAgents(input, taken, full)
    this.placeOwner(heads.get('you'))
    this.placeTags(input.frame)
  }

  private widthOf(el: HTMLElement): number {
    let w = this.widths.get(el)
    if (!w) {
      w = el.offsetWidth
      this.widths.set(el, w)
    }
    return w
  }

  /** Название системы стоит под самой низкой точкой её диска. */
  private placeDiscs({ scene, view }: LabelsInput, taken: Box[]): void {
    for (const el of this.box.querySelectorAll<HTMLElement>('[data-g3]')) {
      const q = scene.discs.find((d) => d.system === el.dataset.g3)
      el.hidden = !q
      if (!q) continue
      const rim = Array.from({ length: 24 }, (_, i) =>
        view.project([q.x + Math.cos((i / 12) * Math.PI) * q.r, 0, q.z + Math.sin((i / 12) * Math.PI) * q.r]),
      )
      const low = rim.reduce((a, b) => (b.y > a.y ? b : a))
      const w = this.widthOf(el)
      taken.push({ left: low.x - w / 2, top: low.y + 12, right: low.x + w / 2, bottom: low.y + 32 })
      move(el, low.x, low.y + 12, ' translateX(-50%)')
    }
  }

  /** Метка «Ждут друг друга» встаёт рядом с кругом туда, где не закрывает агентов. */
  private placeKnot({ frame, knot, height }: LabelsInput, taken: Box[], full: boolean): void {
    const el = this.box.querySelector<HTMLElement>('[data-k3]')
    if (!el) return
    const ring = [...knot].map((id) => frame.heads.get(id)).filter((p): p is Head => Boolean(p))
    el.hidden = !ring.length
    if (!ring.length) return
    const w = this.widthOf(el)
    const cx = ring.reduce((s, p) => s + p.x, 0) / ring.length
    const top = Math.min(...ring.map((p) => p.y))
    const bottom = Math.max(...ring.map((p) => p.y))
    const mid = (top + bottom) / 2
    const boxAt = (dx: number, dy: number): Box => ({ left: cx + dx - w / 2, top: mid + dy, right: cx + dx + w / 2, bottom: mid + dy + KNOT_HEIGHT })
    // Цена места: десять за каждую закрытую головку или название, пятьдесят за выход за край.
    const cost = (dx: number, dy: number): number => {
      const b = boxAt(dx, dy)
      return taken.filter((x) => overlaps(b, x, 3)).length * 10 + (b.top < 2 || b.bottom > height - 2 ? 50 : 0)
    }
    if (!this.knotShift || (full && cost(...this.knotShift) >= 10)) {
      let best = Infinity
      const rows = [top - 58, top - 90, bottom + 34, mid - 15, bottom + 66, top - 124]
      rows.forEach((y, i) =>
        [0, -80, 80].forEach((dx, j) => {
          const c = cost(dx, y - mid) + i + j * 0.5
          if (c < best) {
            best = c
            this.knotShift = [dx, y - mid]
          }
        }),
      )
    }
    const [dx, dy] = this.knotShift ?? [0, 0]
    taken.push(boxAt(dx, dy))
    move(el, cx + dx, mid + dy, ' translateX(-50%)')
  }

  private labelOf(id: AgentRef): Label | null {
    const known = this.labels.get(id)
    if (known?.link.isConnected) return known
    const link = this.link(id)
    const text = link?.querySelector<HTMLElement>('span')
    const time = link?.querySelector<HTMLElement>('em')
    if (!link || !text || !time) return null
    const made: Label = { link, text, time, shownTime: null, width: 0, height: 0, side: null, shift: null, on: false }
    this.labels.set(id, made)
    return made
  }

  /** Сначала важные, остальные — только если есть место. Меньше нуля — не подписываем вовсе. */
  private rank(id: AgentRef, { frame, agents, knot, selected, hovered }: LabelsInput): number {
    if (id === selected || id === hovered) return 99
    if (frame.near) return frame.near.has(id) ? 70 : -1
    const kind = agents.get(id)?.kind
    const state = frame.states.get(id)?.kind ?? 'idle'
    if (knot.has(id)) return 90
    if (state === 'you') return 80
    if (state === 'mute') return 62
    if (kind === 'orchestrator') return 60
    if (stands(state)) return 50
    if (kind === 'service') return 3
    if (kind === 'sub') return state === 'end' ? 1 : 4
    return state === 'work' ? 20 : 10
  }

  private placeAgents(input: LabelsInput, taken: Box[], full: boolean): void {
    const { frame, agents, moment, knot, width, height } = input
    const items = [...frame.heads]
      .filter(([id]) => id !== 'you')
      .map(([id, p]) => ({ id, p, rank: this.rank(id, input) }))
      .sort((a, b) => b.rank - a.rank || b.p.d - a.p.d)

    for (const { id, p, rank } of items) {
      const l = this.labelOf(id)
      const z = frame.states.get(id)
      if (!l || !z) continue
      l.link.hidden = false
      if (full) {
        const time = stands(z.kind) ? dur(moment.t - z.since) : ''
        if (l.shownTime !== time) {
          l.shownTime = time
          l.time.textContent = time
          l.width = 0
        }
        l.link.dataset.st = knot.has(id) ? 'knot' : z.kind
        // Подсказку показывает оболочка. Черта в ней отделяет заголовок от текста.
        const title = AGENT_STATE[z.kind]
        const doing = moment.live ? (agents.get(id)?.doing ?? '').replaceAll('|', '/') : ''
        l.link.dataset.tip = `${title.charAt(0).toUpperCase()}${title.slice(1)}${time ? ` ${time}` : ''}|${doing}`
        if (!l.width) {
          l.width = l.text.offsetWidth
          l.height = l.text.offsetHeight
        }
        this.findSide(l, id, p, rank, width, height, taken)
        l.link.classList.toggle('no', !l.on)
        l.link.classList.toggle('dim', Boolean(frame.near && !frame.near.has(id)))
      }
      move(l.link, p.x, p.y)
      l.link.style.zIndex = String(Math.round(500 + p.d / 4))
      if (l.shift) move(l.text, ...l.shift)
    }
    for (const el of this.box.querySelectorAll<HTMLElement>('[data-n3]')) {
      const id = el.dataset.n3
      if (!id || !frame.heads.has(id)) el.hidden = true
    }
  }

  /** Перебирает двенадцать мест вокруг головки, начиная с прошлого, и берёт первое свободное. */
  private findSide(l: Label, id: AgentRef, p: Head, rank: number, width: number, height: number, taken: Box[]): void {
    const w = l.width
    const h = l.height
    const o = p.r + 3
    const sides: Array<[side: string, dx: number, dy: number]> = [
      ['r', o, -h / 2],
      ['l', -o - w, -h / 2],
      ['b', -w / 2, o - 1],
      ['t', -w / 2, -o - h + 1],
      ['tr', o * 0.6, -o * 0.7 - h],
      ['tl', -o * 0.6 - w, -o * 0.7 - h],
      ['br', o * 0.6, o * 0.7],
      ['bl', -o * 0.6 - w, o * 0.7],
      ['r2', o, -h * 1.15],
      ['l2', -o - w, -h * 1.15],
      ['r3', o, h * 0.15],
      ['l3', -o - w, h * 0.15],
    ]
    if (l.side) sides.sort((a, b) => Number(b[0] === l.side) - Number(a[0] === l.side))
    const fit = sides.find(([side, dx, dy]) => {
      if (rank < 0) return false
      const b: Box = { left: p.x + dx, top: p.y + dy, right: p.x + dx + w, bottom: p.y + dy + h }
      if (b.left < 2 || b.right > width - 2 || b.top < 0 || b.bottom > height) return false
      // Стоящей на месте подписи прощаем касание, иначе она мигала бы на границе.
      const gap = l.on && side === l.side ? -1 : 2
      return rank >= 99 || !taken.some((x) => x.owner !== id && overlaps(b, x, gap))
    })
    if (fit) {
      const [side, dx, dy] = fit
      taken.push({ left: p.x + dx, top: p.y + dy, right: p.x + dx + w, bottom: p.y + dy + h })
      l.side = side
      l.shift = [dx, dy]
    }
    l.on = Boolean(fit)
  }

  /** Прозрачная ссылка поверх нарисованного «Вы». */
  private placeOwner(p: Head | undefined): void {
    const el = this.box.querySelector<HTMLElement>('[data-y3]')
    if (!el) return
    el.hidden = !p
    if (!p) return
    move(el, p.x - p.r, p.y - p.r * 0.8)
    el.style.width = `${p.r * 2}px`
    el.style.height = `${p.r * 1.6}px`
  }

  /** Слова у летящих сообщений: «вопрос», «возражение». */
  private placeTags({ tags }: FrameResult): void {
    const alive = new Set(tags.map((x) => x.pulse))
    for (const [pulse, el] of this.tags) {
      if (alive.has(pulse)) continue
      el.remove()
      this.tags.delete(pulse)
    }
    for (const { pulse, x, y, opacity } of tags) {
      let el = this.tags.get(pulse)
      if (!el) {
        el = document.createElement('span')
        el.className = `p3 t-${pulse.cls}${pulse.to === 'you' ? ' me' : ''}`
        el.textContent = pulse.label
        el.setAttribute('aria-hidden', 'true')
        this.box.append(el)
        this.tags.set(pulse, el)
      }
      move(el, x, y, ' translate(-50%,-50%)')
      el.style.opacity = String(opacity)
    }
  }
}
