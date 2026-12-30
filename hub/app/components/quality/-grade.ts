import { METRIC_BY_ID, PARAMS, type QLevel, type QMetric, type QMetricDef, type QParamDef, type QualityDay } from '#shared/quality'
import { dayMonth } from '~/utils/format'
import type { IconName } from '~/utils/icons'

// Общее для экрана «Качество»: как писать числа, пороги, дни и вывод по дню.

const NBSP = '\u00a0'

/** Уровень показателя: слово и знак. «Терпимо» рисуется половинкой круга, значка у него нет. */
export const LEVEL: Record<QLevel, { label: string; icon: IconName | null }> = {
  good: { label: 'хорошо', icon: 'ok' },
  mid: { label: 'терпимо', icon: null },
  bad: { label: 'плохо', icon: 'x' },
}

/** «3,6»: число как пришло, с запятой. */
export const num = (n: number): string => String(n).replace('.', ',')

/** «37 %», «1,3», «70 тыс. токенов». */
export const withUnit = (def: QMetricDef, value: number): string =>
  def.unit ? `${num(value)}${NBSP}${def.unit.replaceAll(' ', NBSP)}` : num(value)

/** Граница словами: «от 60 %» или «до 10 %». */
const edge = (def: QMetricDef, value: number): string =>
  def.better === 'less' && value === 0 ? num(0) : `${def.better === 'more' ? 'от' : 'до'}${NBSP}${withUnit(def, value)}`

/** Подсказка показателя для data-tip: название, как считается и пороги. */
export function metricTip(def: QMetricDef): { title: string; text: string } {
  const { good, mid } = def
  let limits = 'Для справки, в оценку не входит.'
  if (def.better !== 'info' && good !== undefined && mid !== undefined) {
    limits = good === mid ? `Хорошо: ${edge(def, good)}, иначе плохо.` : `Хорошо: ${edge(def, good)}, терпимо: ${edge(def, mid)}.`
  }
  return { title: def.label, text: `${def.hint} ${limits}` }
}

/** «29 дек» из YYYY-MM-DD. Полдень, чтобы дата не съехала из-за часового пояса. */
export const dayLabel = (day: string): string => dayMonth(`${day}T12:00:00`)

export const scoreOfParam = (day: QualityDay, key: QParamDef['key']): number | null => day.params.find((p) => p.key === key)?.score ?? null

/** Средняя оценка дня по параметрам, у которых она есть, до десятых. */
export function averageOf(day: QualityDay): number | null {
  const scores = day.params.flatMap((p) => (p.score === null ? [] : [p.score]))
  return scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null
}

/** Вид оценки: 1–2 — слабо, 3 — средне, 4–5 — хорошо. */
export const toneOf = (score: number | null): 'none' | QLevel => (score === null ? 'none' : score <= 2 ? 'bad' : score < 4 ? 'mid' : 'good')

/** Во сколько раз значение хуже границы, за которую вышло: так сравниваем показатели с разными единицами. */
function excess(def: QMetricDef, m: QMetric): number {
  const value = m.value ?? 0
  const limit = (m.level === 'bad' ? def.mid : def.good) ?? 0
  if (def.better === 'more') return value > 0 ? limit / value : Number.POSITIVE_INFINITY
  return value / (limit || 1)
}

/** Самый слабый параметр дня и вывод словами. */
export function verdictOf(day: QualityDay): { weakest: QParamDef['key'] | null; text: string } {
  const scored = PARAMS.flatMap((def) => {
    const p = day.params.find((x) => x.key === def.key)
    return p && p.score !== null ? [{ def, score: p.score, metrics: p.metrics }] : []
  })
  if (!scored.length) return { weakest: null, text: 'За этот день оценить пока нечего.' }
  const low = Math.min(...scored.map((p) => p.score))
  if (low === 5) return { weakest: null, text: 'Слабых мест нет: у всех посчитанных параметров 5 из 5.' }

  // При равных оценках слабее тот параметр, у которого хуже худший показатель.
  const tied = scored.filter((p) => p.score === low)
  const worst = tied
    .flatMap((param) =>
      param.metrics.flatMap((m) => {
        const def = METRIC_BY_ID[m.id]
        return def && m.value !== null && (m.level === 'bad' || m.level === 'mid')
          ? [{ param, def, value: m.value, level: m.level, excess: excess(def, m) }]
          : []
      }),
    )
    .reduce<{ param: (typeof tied)[number]; def: QMetricDef; value: number; level: 'bad' | 'mid'; excess: number } | null>((best, x) => {
      if (!best) return x
      if (x.level !== best.level) return x.level === 'bad' ? x : best
      return x.excess > best.excess ? x : best
    }, null)
  const main = worst?.param ?? tied[0]
  if (!main) return { weakest: null, text: '' }

  let text = `Слабее всего «${main.def.title}», ${low} из 5.`
  if (worst) {
    const limit = (worst.level === 'bad' ? worst.def.mid : worst.def.good) ?? 0
    const word = worst.level === 'bad' && worst.def.mid !== worst.def.good ? 'терпимо' : 'хорошо'
    text += ` Хуже всех там показатель «${worst.def.label}»: ${withUnit(worst.def, worst.value)} (${word} ${edge(worst.def, limit)}).`
  }
  const same = tied.filter((p) => p !== main).map((p) => `«${p.def.title}»`)
  if (same.length) text += ` Такая же оценка: ${same.join(', ')}.`
  return { weakest: main.def.key, text }
}
