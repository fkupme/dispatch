import type { QualityReport } from '#shared/quality'

/** Сколько последних дней показываем и как часто перечитываем открытый экран. */
const DAYS = 14
const EVERY_MS = 60_000

/**
 * Отчёты о качестве для экрана «Качество»: по одному на систему, у «Всех систем» — по каждой.
 * Расчёт на сервере тяжёлый, поэтому на события сервера экран не откликается: читает при открытии,
 * при смене системы и раз в минуту, пока вкладка видна. Вызывать один раз, из страницы.
 */
export function useQuality() {
  const { board, sys, gate } = useBoard()
  /** Последние полученные отчёты: при возврате на экран видны сразу, пока грузятся свежие. */
  const reports = useState<Record<string, QualityReport>>('quality', () => ({}))
  /** Почему не загрузился отчёт системы. После удачной загрузки ошибка снимается. */
  const errors = ref<Record<string, string>>({})
  const busy = ref(false)

  // Строка, а не список: доска перечитывается часто, и новый такой же список не должен запускать загрузку.
  const wanted = computed(() => (sys.value === 'all' ? (board.value?.systems ?? []).map((s) => s.id).join(' ') : sys.value))

  async function read(system: string): Promise<QualityReport> {
    const tz = -new Date().getTimezoneOffset()
    let res: Response
    try {
      res = await fetch(`/api/owner/systems/${encodeURIComponent(system)}/quality?days=${DAYS}&tz=${tz}`)
    } catch {
      throw new Error('Нет связи с сервером.')
    }
    const data = await res.json().catch(() => null)
    if (res.status === 401) gate.value = 'login'
    if (!res.ok) throw new Error(data?.error ?? `Сервер ответил ошибкой ${res.status}.`)
    if (!Array.isArray(data?.days)) throw new Error('Сервер прислал непонятный ответ.')
    return data as QualityReport
  }

  /** Номер последней загрузки: ответы прежних, начатых до смены системы, отбрасываем. */
  let run = 0
  let startedAt = 0
  async function load(): Promise<void> {
    const mine = ++run
    startedAt = Date.now()
    busy.value = true
    // Системы читаем по очереди, чтобы не считать все отчёты на сервере разом.
    for (const system of wanted.value.split(' ').filter(Boolean)) {
      let report: QualityReport | null = null
      let error = ''
      try {
        report = await read(system)
      } catch (e) {
        error = (e as Error).message
      }
      if (mine !== run) return
      if (report) reports.value = { ...reports.value, [system]: report }
      const { [system]: _, ...rest } = errors.value
      errors.value = error ? { ...rest, [system]: error } : rest
    }
    busy.value = false
  }

  /** Перечитываем, только если вкладка видна, прошлая загрузка закончилась и ей не меньше минуты. */
  function refresh(): void {
    if (document.visibilityState === 'visible' && !busy.value && Date.now() - startedAt >= EVERY_MS - 1000) void load()
  }

  let timer: ReturnType<typeof setInterval> | null = null
  watch(wanted, () => void load())
  onMounted(() => {
    void load()
    timer = setInterval(refresh, EVERY_MS)
    document.addEventListener('visibilitychange', refresh)
  })
  onBeforeUnmount(() => {
    run++
    if (timer) clearInterval(timer)
    document.removeEventListener('visibilitychange', refresh)
  })

  return { reports, errors, busy, load }
}
