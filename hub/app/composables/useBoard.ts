import type { AgentRef, Board, BoardAgent, BoardAssumption, BoardDecision, BoardTask, BoardThread, WaitTarget } from '#shared/board'

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api/owner/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'Нет связи с сервером.')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Сервер ответил ошибкой ${res.status}.`)
  return data as T
}

let source: EventSource | null = null
let reloadTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Общее состояние дашборда: доска с сервера, выбранная система, связь и действия владельца.
 * Экраны только читают доску и вызывают действия отсюда, сами к серверу не ходят.
 */
export function useBoard() {
  const board = useState<Board | null>('board', () => null)
  /** 'all' или короткое имя системы. */
  const sys = useState<string>('sys', () => 'all')
  /** unknown — ещё не знаем, login — нужен ключ владельца, ok — вошли. */
  const gate = useState<'unknown' | 'login' | 'ok'>('gate', () => 'unknown')
  const offline = useState<boolean>('offline', () => false)

  async function load(): Promise<void> {
    try {
      board.value = await api<Board>('board')
      gate.value = 'ok'
      offline.value = false
    } catch (e) {
      const status = (e as ApiError).status
      if (status === 401 || status === 503) gate.value = 'login'
      else offline.value = true
    }
  }

  /** Сервер сообщил об изменении: перечитываем доску, но не чаще трёх раз в секунду. */
  function scheduleReload(): void {
    if (reloadTimer) return
    reloadTimer = setTimeout(() => {
      reloadTimer = null
      void load()
    }, 300)
  }

  function connect(): void {
    if (source || !import.meta.client) return
    source = new EventSource('/api/owner/stream')
    source.onmessage = scheduleReload
    source.onopen = () => {
      if (offline.value) void load()
    }
    source.onerror = () => {
      offline.value = true
    }
  }

  async function login(token: string): Promise<void> {
    await api('login', { token })
    await load()
    connect()
  }

  function setSystem(id: string): void {
    sys.value = id
    if (import.meta.client) localStorage.setItem('hub-system', id)
  }

  // ---------- чтение ----------

  const agentsById = computed(() => new Map((board.value?.agents ?? []).map((a) => [a.id, a])))
  const tasksByKey = computed(() => new Map((board.value?.tasks ?? []).map((t) => [`${t.system}/${t.key}`, t])))
  const decisionsByKey = computed(() => new Map((board.value?.decisions ?? []).map((d) => [`${d.system}/${d.key}`, d])))
  const threadsById = computed(() => new Map((board.value?.threads ?? []).map((t) => [t.id, t])))

  const agent = (id: AgentRef | 'you' | null | undefined): BoardAgent | undefined => (id ? agentsById.value.get(id) : undefined)
  const task = (system: string, key: string | null | undefined): BoardTask | undefined =>
    key ? tasksByKey.value.get(`${system}/${key}`) : undefined
  const decision = (system: string, key: string | null | undefined): BoardDecision | undefined =>
    key ? decisionsByKey.value.get(`${system}/${key}`) : undefined
  const thread = (id: number | null | undefined): BoardThread | undefined => (id ? threadsById.value.get(id) : undefined)
  const systemName = (id: string): string => board.value?.systems.find((s) => s.id === id)?.name ?? id

  /** Имя для подписи: агент, «вы», «хаб» или «очередь прогонов». */
  const name = (id: WaitTarget | null | undefined): string =>
    id === 'you' ? 'вы' : id === 'queue' ? 'очередь прогонов' : id ? (agent(id)?.name ?? id) : 'хаб'

  /** Попадает ли объект в выбранную систему. */
  const inSys = (x: { system: string }): boolean => sys.value === 'all' || x.system === sys.value

  /** Конец цепочки ожидания: кого на самом деле ждёт агент. */
  const rootOf = (a: BoardAgent): WaitTarget | undefined => {
    let x: BoardAgent | undefined = a
    for (let n = 0; x?.wait && n < 9; n++) {
      if (x.wait.to === 'you' || x.wait.to === 'queue') return x.wait.to
      x = agent(x.wait.to)
    }
    return x?.id
  }

  /** Решения, которые ждут владельца. Временные сюда не входят: по ним работа не стоит. */
  const waitingForOwner = (system?: string): BoardDecision[] =>
    (board.value?.decisions ?? []).filter(
      (d) => d.status === 'open' && d.kind !== 'temp' && (!system || system === 'all' || d.system === system),
    )

  /**
   * Круги взаимного ожидания: агенты, которые ждут друг друга по кругу. Каждый круг — список агентов
   * по порядку ожидания. Владелец тут не поможет, разбирает оркестратор.
   */
  const waitRings = computed<BoardAgent[][]>(() => {
    const rings: BoardAgent[][] = []
    const seen = new Set<string>()
    for (const start of (board.value?.agents ?? []).filter((a) => inSys(a) && a.wait && a.state !== 'end')) {
      if (seen.has(start.id)) continue
      const path: BoardAgent[] = []
      let x: BoardAgent | undefined = start
      while (x && x.wait && x.wait.to !== 'you' && x.wait.to !== 'queue' && !path.includes(x)) {
        path.push(x)
        x = agent(x.wait.to)
      }
      const at = x ? path.indexOf(x) : -1
      if (at >= 0) {
        const ring = path.slice(at)
        if (!ring.some((a) => seen.has(a.id))) rings.push(ring)
        ring.forEach((a) => seen.add(a.id))
      }
    }
    return rings
  })

  /** Допущение по номеру. */
  const assumption = (id: number | null | undefined): BoardAssumption | undefined =>
    id ? board.value?.assumptions.find((a) => a.id === id) : undefined

  /** Короткое название системы для тесных мест. */
  const systemShort = (id: string): string => {
    const s = board.value?.systems.find((x) => x.id === id)
    return s?.short || s?.name || id
  }

  /** Кто стоит из-за владельца напрямую и кто следом за ними. */
  const holders = computed(() => {
    const waiting = (board.value?.agents ?? []).filter((a) => inSys(a) && a.wait && a.state !== 'end')
    return {
      direct: waiting.filter((a) => a.wait!.to === 'you'),
      behind: waiting.filter((a) => a.wait!.to !== 'you' && rootOf(a) === 'you'),
    }
  })

  // ---------- действия владельца ----------

  async function act<T>(path: string, body: unknown): Promise<T> {
    const result = await api<T>(path, body)
    await load()
    return result
  }

  const approve = (d: BoardDecision, option: string, note?: string) =>
    act(`systems/${d.system}/decisions/${encodeURIComponent(d.key)}/approve`, { option, note })
  const giveBack = (d: BoardDecision, note: string) =>
    act(`systems/${d.system}/decisions/${encodeURIComponent(d.key)}/return`, { note })
  const undo = (d: BoardDecision) =>
    act<{ undone: 'full' | 'cancel-sent' }>(`systems/${d.system}/decisions/${encodeURIComponent(d.key)}/undo`, {})
  const say = (system: string, payload: { to?: string[]; thread?: number; reply_to?: number; type?: string; text: string }) =>
    act<{ id: number; thread: number }>(`systems/${system}/say`, payload)
  const flagSummary = (system: string, messageId: number, reason?: string) =>
    act(`systems/${system}/summaries/${messageId}/flag`, { reason })
  const markSeen = () => act('seen', { last_event_id: board.value?.lastEventId ?? 0 })
  const rollback = (d: BoardDecision) => act(`systems/${d.system}/decisions/${encodeURIComponent(d.key)}/rollback`, {})
  const reviewAssumptions = (system: string, ids: number[], verdict: 'ok' | 'redo', note?: string) =>
    act<{ task: string | null }>(`systems/${system}/assumptions/review`, { ids, verdict, note })
  const undoAssumptionReview = (system: string, ids: number[]) => act(`systems/${system}/assumptions/undo`, { ids })

  return {
    board,
    sys,
    gate,
    offline,
    load,
    connect,
    login,
    setSystem,
    agent,
    task,
    decision,
    thread,
    name,
    systemName,
    inSys,
    rootOf,
    waitRings,
    assumption,
    systemShort,
    waitingForOwner,
    holders,
    approve,
    giveBack,
    undo,
    say,
    flagSummary,
    markSeen,
    rollback,
    reviewAssumptions,
    undoAssumptionReview,
  }
}
