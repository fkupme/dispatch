// Шкала качества работы системы: восемь параметров, у каждого несколько показателей.
// Сервер считает значения показателей за день, этот файл решает, хорошо это или плохо,
// и выводит оценку параметра от 1 до 5. Экран берёт названия и пороги отсюда же.
//
// Пороги предварительные: выставлены по первому дню живой команды и ещё не согласованы с владельцем.
// Меняются только здесь, в таблице METRICS.

export type QParamKey = 'result' | 'autonomy' | 'load' | 'planning' | 'context' | 'links' | 'checks' | 'cost'
export type QLevel = 'good' | 'mid' | 'bad'

export interface QParamDef {
  key: QParamKey
  title: string
  /** На какой вопрос владельца отвечает параметр. */
  question: string
  /** Чего хаб по этому параметру не видит: продолжение фразы «Хаб не видит: …», со строчной буквы. */
  blind: string
}

export const PARAMS: QParamDef[] = [
  { key: 'result', title: 'Результат', question: 'Сколько работы дошло до приёмки и выпуска', blind: 'выпуск, который команда не отметила командой hub release.' },
  { key: 'autonomy', title: 'Автономность', question: 'Сколько раз команде понадобился владелец', blind: 'ваши ответы в чатах лидов и исполнителей отдельно от ответов оркестратору.' },
  { key: 'load', title: 'Загрузка', question: 'Сколько времени агенты работают, а сколько стоят', blind: 'причину простоя агента.' },
  { key: 'planning', title: 'Планирование', question: 'Заведены ли задачи целиком и совпадает ли доска с делом', blind: 'размер задачи и верность её цели.' },
  { key: 'context', title: 'Контекст', question: 'Как быстро агент забывает и что он при этом теряет', blind: 'потерю правил после сжатия.' },
  { key: 'links', title: 'Связь', question: 'Доходят ли сообщения и не стал ли оркестратор узким местом', blind: 'содержание переписки.' },
  { key: 'checks', title: 'Качество', question: 'Проверена ли принятая работа', blind: 'ошибки, найденные после выкладки.' },
  { key: 'cost', title: 'Цена', question: 'Во что обошёлся день: лимит подписки и время машины', blind: 'расход лимита между отчётами оркестратора.' },
]

export interface QMetricDef {
  id: string
  param: QParamKey
  label: string
  /** Единица после числа: '%', 'мин', 'ч', 'с', 'тыс. токенов' или пусто для штук и долей. */
  unit: string
  /** more — чем больше, тем лучше; less — чем меньше, тем лучше; info — показатель для справки, в оценку не входит. */
  better: 'more' | 'less' | 'info'
  /** Граница «хорошо»: значение не хуже этого. У info нет. */
  good?: number
  /** Граница «терпимо»: значение не хуже этого, но хуже good. Всё, что хуже, — «плохо». */
  mid?: number
  /** Как считается, одной фразой для подсказки. */
  hint: string
}

export const METRICS: QMetricDef[] = [
  // Результат
  { id: 'released', param: 'result', label: 'Выпусков отмечено', unit: '', better: 'more', good: 1, mid: 1, hint: 'Сколько раз за день команда отметила выпуск командой hub release.' },
  { id: 'unreleased', param: 'result', label: 'Принято, но не выпущено', unit: '', better: 'less', good: 0, mid: 3, hint: 'Принятые задачи, у которых на конец дня нет отметки о выпуске.' },
  { id: 'accepted_per_agent', param: 'result', label: 'Принято задач на агента', unit: '', better: 'more', good: 1, mid: 0.5, hint: 'Принятые за день задачи, делённые на число агентов команды.' },
  { id: 'cycle_hours', param: 'result', label: 'От начала работы до приёмки', unit: 'ч', better: 'less', good: 4, mid: 8, hint: 'Медиана по задачам, принятым за день: от первого перехода в работу до приёмки.' },

  // Автономность
  { id: 'owner_prompts', param: 'autonomy', label: 'Ваших сообщений команде', unit: '', better: 'less', good: 10, mid: 25, hint: 'Сколько раз за день вы написали в чат агента. Считается с версии набора, которая сообщает об этом хабу.' },
  { id: 'orch_turns', param: 'autonomy', label: 'Сообщений оркестратора в вашем чате', unit: '', better: 'less', good: 60, mid: 150, hint: 'Каждый ход оркестратора заканчивается текстом в вашем чате. Считаются его ходы за день.' },
  { id: 'owner_wait_min', param: 'autonomy', label: 'Команда ждала вас', unit: 'мин', better: 'less', good: 30, mid: 120, hint: 'Сколько минут за день стояла отметка «жду владельца» или была открыта карточка решения.' },
  { id: 'decision_answer_min', param: 'autonomy', label: 'Карточка ждала ответа', unit: 'мин', better: 'less', good: 15, mid: 60, hint: 'Медиана по карточкам решений, на которые вы ответили за день.' },

  // Загрузка
  { id: 'working_share', param: 'load', label: 'Доля времени в работе', unit: '%', better: 'more', good: 60, mid: 40, hint: 'Сколько времени агенты команды были в ходе, от появления каждого до последнего события дня.' },
  { id: 'queue_share', param: 'load', label: 'Из рабочего времени ушло на очередь и прогоны', unit: '%', better: 'less', good: 10, mid: 25, hint: 'Агент в ходе, но ждёт слот в очереди или конец своего прогона.' },
  { id: 'nobody_share', param: 'load', label: 'Никто не работал', unit: '%', better: 'less', good: 5, mid: 15, hint: 'Доля дня, когда не работал ни один агент и при этом команда не ждала владельца.' },
  { id: 'avg_working', param: 'load', label: 'Работают одновременно, в среднем', unit: '', better: 'info', hint: 'Среднее число агентов в ходе за день. В примечании — сколько их в команде.' },

  // Планирование
  { id: 'with_owner', param: 'planning', label: 'Задач с ответственным', unit: '%', better: 'more', good: 95, mid: 80, hint: 'Среди задач, которые за день были открыты или заведены.' },
  { id: 'with_independent', param: 'planning', label: 'Задач с независимой проверкой', unit: '%', better: 'more', good: 90, mid: 70, hint: 'Среди тех же задач: есть хотя бы одна проверка, помеченная независимой.' },
  { id: 'returns', param: 'planning', label: 'Возвратов с приёмки на принятую задачу', unit: '%', better: 'less', good: 20, mid: 50, hint: 'Переходы из REVIEW обратно в RUNNING за день, делённые на число принятых задач.' },
  { id: 'board_lag', param: 'planning', label: 'Работа идёт, а на доске не начата', unit: '', better: 'less', good: 0, mid: 2, hint: 'Задачи в PENDING на конец дня, по которым за день есть контрольные точки или отмеченные проверки.' },
  { id: 'added', param: 'planning', label: 'Задач добавлено по ходу', unit: '', better: 'info', hint: 'Задачи, заведённые за день. В примечании — сколько всего открытых.' },

  // Контекст
  { id: 'base_tokens', param: 'context', label: 'Занято контекста на входе', unit: 'тыс. токенов', better: 'less', good: 40, mid: 70, hint: 'Медиана по сессиям, начатым за день: размер контекста на первом ходе, до любой работы. Считается с версии набора, которая сообщает об этом хабу.' },
  { id: 'compactions_per_hour', param: 'context', label: 'Сжатий на час работы агента', unit: '', better: 'less', good: 0.25, mid: 0.5, hint: 'Сжатия контекста за день, делённые на часы, которые агенты провели в ходе.' },
  { id: 'checkpoint_before', param: 'context', label: 'Сжатий со свежей контрольной точкой', unit: '%', better: 'more', good: 80, mid: 50, hint: 'Доля сжатий, перед которыми за 10 минут агент записал контрольную точку.' },
  { id: 'replacements', param: 'context', label: 'Замен сессий на 10 агентов', unit: '', better: 'less', good: 1, mid: 3, hint: 'Новые сессии агентов, у которых сессия уже была, в пересчёте на 10 агентов команды.' },

  // Связь
  { id: 'orch_share', param: 'links', label: 'Доля сообщений от оркестратора', unit: '%', better: 'less', good: 25, mid: 40, hint: 'Среди сообщений, которые за день написали агенты команды.' },
  { id: 'answer_min', param: 'links', label: 'Вопрос ждал ответа', unit: 'мин', better: 'less', good: 5, mid: 15, hint: 'Медиана по вопросам агентов, на которые за день ответили.' },
  { id: 'unanswered', param: 'links', label: 'Вопросов без ответа', unit: '%', better: 'less', good: 5, mid: 15, hint: 'Вопросы агентов за день, которые старше 30 минут и остались без ответа.' },
  { id: 'delivery_p90', param: 'links', label: 'Доставка сообщения, 9 из 10 быстрее', unit: 'с', better: 'less', good: 60, mid: 180, hint: 'От отправки до доставки адресату, 90-й процентиль по доставкам дня.' },
  { id: 'orch_wakes', param: 'links', label: 'Пробуждений оркестратора в час', unit: '', better: 'less', good: 6, mid: 12, hint: 'Ходы оркестратора за день, делённые на длину дня в часах.' },

  // Качество
  { id: 'evidence_share', param: 'checks', label: 'Пройденных проверок с доказательством', unit: '%', better: 'more', good: 90, mid: 70, hint: 'Среди проверок, отмеченных пройденными за день.' },
  { id: 'independent_passed', param: 'checks', label: 'Принятых задач с пройденной независимой проверкой', unit: '%', better: 'more', good: 90, mid: 70, hint: 'Среди задач, принятых за день.' },
  { id: 'reopened', param: 'checks', label: 'Принятых задач вернули в работу', unit: '', better: 'less', good: 0, mid: 1, hint: 'Задачи, которые за день ушли из ACCEPTED в другое состояние.' },

  // Цена
  { id: 'limit_points', param: 'cost', label: 'Израсходовано недельного лимита', unit: 'п.', better: 'less', good: 8, mid: 14, hint: 'Прирост расхода за день по отчётам оркестратора, в процентных пунктах.' },
  { id: 'limit_per_task', param: 'cost', label: 'Пунктов лимита на принятую задачу', unit: 'п.', better: 'less', good: 1, mid: 2, hint: 'Расход лимита за день, делённый на число принятых задач.' },
  { id: 'runs_ok', param: 'cost', label: 'Успешных тяжёлых прогонов', unit: '%', better: 'more', good: 70, mid: 50, hint: 'Завершённые успешно среди завершённых. Отменённые не считаются.' },
  { id: 'machine_min', param: 'cost', label: 'Машина занята прогонами', unit: 'мин', better: 'info', hint: 'Сумма времени тяжёлых и лёгких прогонов за день.' },
]

export interface QMetric {
  id: string
  /** null — за этот день показатель не посчитать: нет данных или не на что делить. */
  value: number | null
  /** null у показателей для справки и там, где нет значения. */
  level: QLevel | null
  /** Короткое уточнение к числу: «11 из 25», «из 10 агентов». */
  note?: string
}

export interface QParam {
  key: QParamKey
  /** От 1 до 5. null — ни один показатель параметра за день не посчитался. */
  score: number | null
  metrics: QMetric[]
}

export interface QualityDay {
  /** День по часам владельца: YYYY-MM-DD. */
  day: string
  /** Первое и последнее событие системы за этот день. */
  from: string
  to: string
  /** День ещё идёт. */
  partial: boolean
  /** Сколько агентов команды (оркестратор, лиды, исполнители) работало в этот день. */
  agents: number
  params: QParam[]
  /** Сколько агентов в среднем работало в каждый час суток по часам владельца, 24 значения. null — час вне дня системы. */
  hours: Array<number | null>
}

export interface QualityReport {
  system: string
  /** Смещение часов владельца от UTC в минутах, с которым нарезаны дни. */
  tz: number
  /** Дни с событиями, новые сверху. */
  days: QualityDay[]
}

export const METRIC_BY_ID: Record<string, QMetricDef> = Object.fromEntries(METRICS.map((m) => [m.id, m]))

/** Уровень значения по порогам показателя. У показателя для справки и у пустого значения уровня нет. */
export function levelOf(def: QMetricDef, value: number | null): QLevel | null {
  if (value === null || def.better === 'info' || def.good === undefined || def.mid === undefined) return null
  if (def.better === 'more') return value >= def.good ? 'good' : value >= def.mid ? 'mid' : 'bad'
  return value <= def.good ? 'good' : value <= def.mid ? 'mid' : 'bad'
}

/**
 * Оценка параметра по уровням его показателей: все хорошие — 5, все плохие — 1.
 * Показатели без уровня в оценку не входят.
 */
export function scoreOf(levels: Array<QLevel | null>): number | null {
  const marks = levels.filter((l): l is QLevel => l !== null).map((l) => (l === 'good' ? 2 : l === 'mid' ? 1 : 0))
  if (!marks.length) return null
  const mean = marks.reduce<number>((a, b) => a + b, 0) / marks.length
  return 1 + Math.round((4 * mean) / 2)
}

/** Собирает параметры из посчитанных значений: расставляет уровни и оценки. Порядок как в PARAMS и METRICS. */
export function gradeDay(values: Record<string, { value: number | null; note?: string }>): QParam[] {
  return PARAMS.map((p) => {
    const metrics = METRICS.filter((m) => m.param === p.key).map((def) => {
      const v = values[def.id] ?? { value: null }
      const metric: QMetric = { id: def.id, value: v.value, level: levelOf(def, v.value) }
      if (v.note) metric.note = v.note
      return metric
    })
    return { key: p.key, score: scoreOf(metrics.map((m) => m.level)), metrics }
  })
}
