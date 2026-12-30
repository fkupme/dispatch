// Общие правила и состояние экрана «Допущения».
// Имя файла начинается с дефиса, чтобы Nuxt не принял его за компонент.
import { inject, type ComputedRef, type InjectionKey, type Ref } from 'vue'
import type { BoardAssumption, TouchDepth } from '#shared/board'
import { TOUCH_DEPTH } from '~/utils/format'

export type Touch = BoardAssumption['touches'][number]
export type AssumptionLevel = BoardAssumption['level']

/** Ступени в том порядке, в каком их читает владелец: сначала то, что ждёт его «да». */
export const LEVELS: AssumptionLevel[] = ['approve', 'inform', 'record']
/** Глубины от лёгкой к тяжёлой, для подписи под заголовком. */
export const DEPTHS: TouchDepth[] = ['touch', 'edit', 'rework']

/** Номер допущения, как его видит владелец: «Д-12». */
export const assumptionLabel = (a: { id: number }): string => `Д-${a.id}`
export const assumptionTo = (a: { id: number }): string => `/assume/${a.id}`

/**
 * Можно ли разобрать допущение в журнале. Верхняя ступень сюда не входит:
 * работа по ней не начата, и отвечают на неё карточкой в «Требует решения».
 */
export const reviewable = (a: BoardAssumption): boolean => a.status === 'open' && a.level !== 'approve'

/** Глубина, с которой допущение заденет раздел. Раздел назван дважды — берём самую тяжёлую. */
export const depthOf = (a: BoardAssumption, section: string): TouchDepth | undefined =>
  a.touches.reduce<TouchDepth | undefined>(
    (best, t) => (t.section === section && (!best || TOUCH_DEPTH[t.depth].level > TOUCH_DEPTH[best].level) ? t.depth : best),
    undefined,
  )

/** Разделы от самой глубокой переделки к лёгкой. */
export const byDepth = (touches: Touch[]): Touch[] =>
  [...touches].sort((a, b) => TOUCH_DEPTH[b.depth].level - TOUCH_DEPTH[a.depth].level)

/** Что заденет переделка всех допущений разом: по каждому разделу самая тяжёлая глубина. */
export function mergeTouches(list: BoardAssumption[]): Touch[] {
  const worst = new Map<string, TouchDepth>()
  for (const a of list) {
    for (const t of a.touches) {
      const was = worst.get(t.section)
      if (!was || TOUCH_DEPTH[t.depth].level > TOUCH_DEPTH[was].level) worst.set(t.section, t.depth)
    }
  }
  return byDepth([...worst].map(([section, depth]) => ({ section, depth })))
}

/** Отбор по разделу: действует только на таблицу своей системы. */
export interface SectionFilter {
  system: string
  section: string
}

/** Состояние и действия экрана, которые нужны строкам, карточке и подсказке. Держит их страница. */
export interface AssumeScreen {
  /** Открытое допущение: то, что в адресе. */
  current: ComputedRef<BoardAssumption | null>
  filter: Ref<SectionFilter | null>
  toggleFilter: (system: string, section: string) => void
  isChecked: (id: number) => boolean
  toggle: (id: number) => void
  /** Отмечает все, а если все уже отмечены — снимает. */
  toggleMany: (ids: number[]) => void
  /** Раскрыт ли список разобранных у системы. */
  oldOpen: Ref<Record<string, boolean>>
  /** Нет связи или запрос ещё идёт: действия владельца закрыты. */
  locked: ComputedRef<boolean>
  acceptOne: (a: BoardAssumption) => void
  redoOne: (a: BoardAssumption) => void
  returnOne: (a: BoardAssumption) => void
}

export const ASSUME_SCREEN: InjectionKey<AssumeScreen> = Symbol('assume-screen')

export function useAssumeScreen(): AssumeScreen {
  const screen = inject(ASSUME_SCREEN)
  if (!screen) throw new Error('Компонент журнала допущений работает только внутри экрана «Допущения».')
  return screen
}
