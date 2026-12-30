// Общее состояние экрана «Связи»: какую минуту показываем, кто выбран, вид и движение.
// Страница создаёт его один раз (provideLinks), карта, шкала времени и боковая панель берут готовое (useLinks).
// Имя файла начинается с дефиса, чтобы Nuxt не принял его за компонент.
import { computed, inject, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import type { InjectionKey } from 'vue'
import { useRoute, useRouter, useState } from '#imports'
import type { AgentRef, BoardAgent } from '#shared/board'
import { useBoard } from '~/composables/useBoard'
import { PULSE_MS, type Pulse } from './-draw'
import { type Moment, type Talk, isShown, toFights, toMinutes, toSceneAgent, toSceneMessages, toTalks } from './-model'
import { type Camera, HOME } from './-scene'

/** За столько секунд проигрывается всё, что было без владельца. */
const REPLAY_SEC = 28
/** Летит не больше стольких сообщений разом: остальные видно в списке справа. */
const MAX_PULSES = 8
/** Отрезки состояний доска хранит за сутки: дальше назад карте показать нечего. */
const DAY = 1440
/** Насколько раньше ухода владельца начинается шкала, минут. */
const LEAD = 100

// Камера и летящие сообщения меняются на каждом кадре, поэтому живут вне реактивности Vue.
// Камера переживает уход на другой экран: вернувшись, владелец видит карту, какой её оставил.
const camera: Camera = { ...HOME, plan: 0, phase: 0, fit: null, snap: true }

function createLinks() {
  const { board, sys, offline, inSys, agent, rootOf, waitRings, setSystem } = useBoard()
  const route = useRoute()
  const router = useRouter()

  // ---------- вид ----------
  const flat = useState<boolean>('linksFlat', () => false)
  /** Выбор владельца. null — слушаемся настройки системы «меньше движения». */
  const motion = useState<boolean | null>('linksMotion', () => null)
  /** Вид повернули или приблизили: есть что возвращать. */
  const turned = useState<boolean>('linksTurned', () => false)
  const calmQuery = matchMedia('(prefers-reduced-motion: reduce)')
  const calm = ref(calmQuery.matches)
  const onCalm = (e: MediaQueryListEvent): void => {
    calm.value = e.matches
  }
  onMounted(() => calmQuery.addEventListener('change', onCalm))
  onBeforeUnmount(() => calmQuery.removeEventListener('change', onCalm))
  const moving = computed(() => motion.value ?? !calm.value)

  /** Связь с холстом. Настоящие функции подставляет карта, когда появляется на экране. */
  const stage = {
    camera,
    pulses: [] as Pulse[],
    wake: (): void => {},
    clearPulses: (): void => {},
    focusNode: (_id: AgentRef): void => {},
  }

  function resetView(): void {
    Object.assign(camera, HOME)
    turned.value = false
    stage.wake()
  }

  // ---------- данные ----------
  const agents = computed<BoardAgent[]>(() => (board.value?.agents ?? []).filter(inSys))
  const nodes = computed(() => agents.value.map((a) => toSceneAgent(a, rootOf(a) === 'you')))
  const systems = computed(() => (board.value?.systems ?? []).filter((s) => inSys({ system: s.id })))
  const threads = computed(() => (board.value?.threads ?? []).filter(inSys))
  const messages = computed(() => toSceneMessages(threads.value))
  const talks = computed(() => toTalks(messages.value))
  const fights = computed(() => toFights(threads.value))
  const knot = computed(() => new Set(waitRings.value.flat().map((a) => a.id)))

  // ---------- время ----------
  /** Показанная минута. null — настоящее. */
  const time = useState<number | null>('linksTime', () => null)
  const playing = useState<boolean>('linksPlaying', () => false)
  /** Та же минута для боковой панели: при проигрывании она обновляется реже, чтобы список не мелькал. */
  const sideTime = ref<number | null>(time.value)

  const now = computed(() => (board.value ? toMinutes(board.value.now) : 0))
  /** Когда владелец смотрел в последний раз. Отметки нет или она старше суток — считаем, что сутки назад. */
  const left = computed(() => {
    const seen = board.value?.seenAt
    return Math.min(now.value, Math.max(now.value - DAY, seen ? toMinutes(seen) : 0))
  })
  const start = computed(() => Math.max(now.value - DAY, left.value - LEAD))
  /** Владелец только что всё посмотрел: проигрывать нечего. */
  const nothingMissed = computed(() => now.value - left.value < 1)

  const momentOf = (t: number | null): Moment => ({
    t: t ?? now.value,
    live: t === null,
    muteAfter: board.value?.muteAfterMin ?? 0,
  })
  const moment = computed(() => momentOf(time.value))
  const sideMoment = computed(() => momentOf(sideTime.value))
  const shown = computed(() => nodes.value.filter((a) => isShown(a, sideMoment.value)))

  function launch(list: Talk[]): void {
    const start = performance.now()
    for (const { from, to, cls, label } of list.slice(-MAX_PULSES)) stage.pulses.push({ from, to, cls, label, start })
    stage.pulses.splice(0, Math.max(0, stage.pulses.length - MAX_PULSES))
    stage.wake()
  }

  /** Время прошло от одной минуты до другой: сообщения между ними пролетают по карте. */
  function pass(from: number, to: number): void {
    const list = talks.value.filter((m) => m.at > from && m.at <= to)
    if (list.length) launch(list)
    if (list.length || Math.floor(from / 10) !== Math.floor(to / 10)) sideTime.value = to
  }

  function goLive(): void {
    playing.value = false
    time.value = null
    sideTime.value = null
  }

  /** Шаг проигрывания. Вызывает карта из своего кадра. */
  function advance(seconds: number): void {
    const from = time.value
    if (from === null) return goLive()
    const span = now.value - (nothingMissed.value ? start.value : left.value)
    const to = from + (seconds * span) / REPLAY_SEC
    if (to >= now.value) {
      pass(from, now.value)
      goLive()
      return
    }
    time.value = to
    pass(from, to)
  }

  function togglePlay(): void {
    if (playing.value) playing.value = false
    else {
      if (time.value === null || time.value >= now.value - 1) {
        if (nothingMissed.value) return
        time.value = left.value
        stage.clearPulses()
      }
      playing.value = true
    }
    sideTime.value = time.value
    stage.wake()
  }

  /** Владелец двинул ползунок. */
  function scrub(value: number): void {
    const before = moment.value.t
    playing.value = false
    time.value = value >= now.value ? null : value
    // Короткий шаг вперёд показывает, что пролетело. На длинном скачке это была бы каша.
    if (value > before && value - before < 20) pass(before, value)
    sideTime.value = time.value
    stage.wake()
  }

  // Новые сообщения узнаём по номерам, которых на прошлой доске не было.
  const idsOnBoard = (): Set<number> => new Set((board.value?.threads ?? []).flatMap((t) => t.messages.map((m) => m.id)))
  let known = idsOnBoard()
  watch(board, () => {
    const before = known
    known = idsOnBoard()
    if (time.value !== null || document.hidden) return
    const fresh = messages.value.filter((m) => !before.has(m.id))
    if (fresh.length) launch(toTalks(fresh))
  })
  // Доска обновилась, а показанная минута ушла за край шкалы: возвращаем её на край.
  watch(
    start,
    (from) => {
      if (time.value !== null && time.value < from) {
        time.value = from
        sideTime.value = from
      }
    },
    { immediate: true },
  )

  // ---------- выбор ----------
  const selected = computed<BoardAgent | null>(() => {
    const id = route.params.id
    const a = typeof id === 'string' && id ? agent(id) : undefined
    return a && inSys(a) ? a : null
  })

  async function clearSelection(): Promise<void> {
    const id = selected.value?.id
    await router.replace('/links')
    await nextTick()
    if (id) stage.focusNode(id)
  }

  // Систему меняет владелец в шапке — выбор сбрасывается — или сам экран, когда агента открыли по прямой ссылке.
  let adopted: string | null = null
  watch(sys, (value) => {
    const mine = adopted === value
    adopted = null
    if (!mine && route.params.id) void router.replace('/links')
  })
  watch(
    () => route.params.id,
    (id) => {
      const a = typeof id === 'string' ? agent(id) : undefined
      if (a && sys.value !== 'all' && a.system !== sys.value) {
        adopted = a.system
        setSystem(a.system)
      }
    },
    { immediate: true },
  )

  return {
    stage, flat, motion, moving, turned, resetView, offline,
    agents, nodes, systems, messages, talks, fights, knot, shown,
    now, left, start, nothingMissed, time, playing, moment, sideMoment, advance, togglePlay, scrub, goLive,
    selected, clearSelection,
  }
}

export type Links = ReturnType<typeof createLinks>
const KEY: InjectionKey<Links> = Symbol('links')

export function provideLinks(): Links {
  const links = createLinks()
  provide(KEY, links)
  return links
}

export function useLinks(): Links {
  const links = inject(KEY)
  if (!links) throw new Error('useLinks вызван вне экрана «Связи»')
  return links
}

/** Убирает отлетевшие импульсы. */
export function dropOldPulses(pulses: Pulse[], now: number): void {
  for (let i = pulses.length - 1; i >= 0; i--) {
    const p = pulses[i]
    if (p && now - p.start >= PULSE_MS) pulses.splice(i, 1)
  }
}
