// Контракт между сервером и дашбордом: одна «доска» со всем, что показывают пять экранов.
// Сервер собирает её в GET /api/owner/board, экраны только читают.
// Имена полей повторяют модель принятого макета (docs/design/mockup.js), время везде в ISO 8601.

/** Идентификатор агента на доске: «<система>:<номер записи>», у временного помощника «<система>:s<номер запуска>». */
export type AgentRef = string
/** Адресат ожидания: агент, владелец или очередь прогонов. */
export type WaitTarget = AgentRef | 'you' | 'queue'

/**
 * Состояние агента. Выводится сервером из данных, руками не задаётся:
 * you — ждёт владельца, wait — ждёт коллегу, queue — стоит в очереди прогонов,
 * work — работает, mute — числится работающим, но давно молчит, idle — простаивает, end — закончил.
 */
export type AgentState = 'you' | 'wait' | 'queue' | 'work' | 'mute' | 'idle' | 'end'

export type TaskStatus = 'PENDING' | 'READY' | 'RUNNING' | 'BLOCKED' | 'REVIEW' | 'ACCEPTED' | 'STALE'
export type MessageType = 'note' | 'question' | 'blocker' | 'proposal' | 'objection' | 'result' | 'cancel'

export interface BoardSystem {
  /** Короткое имя системы, оно же в адресах. */
  id: string
  name: string
  /** Короткое название для тесных мест, до 12 знаков, из устава (`charter.short`). Нет — показываем полное. */
  short: string | null
  /** Первый оркестратор системы. */
  orchestrator: AgentRef | null
  /** Когда слушатель и сессия выжимок последний раз выходили на связь. */
  ringPollAt: string | null
  summaryPollAt: string | null
  /** Разделы проекта из устава: по ним считают, что заденет допущение. */
  sections: string[]
}

export interface AgentSegment {
  from: string
  /** null — длится сейчас. */
  to: string | null
  /** w — работал, i — простаивал, a — ждал коллегу, q — стоял в очереди прогонов, y — ждал владельца. */
  kind: 'w' | 'i' | 'a' | 'q' | 'y'
}

export interface BoardAgent {
  id: AgentRef
  system: string
  name: string
  /** Две буквы для кружка. */
  initials: string
  role: string
  kind: 'orchestrator' | 'lead' | 'executor' | 'service' | 'sub'
  parent: AgentRef | null
  /** fork — получил контекст родителя, brief — начал с чистого брифа. */
  inherit: 'fork' | 'brief' | null
  /** Когда появился: вступил в команду, у временного помощника — запущен. */
  born: string
  ended: string | null
  /** Реально загруженные скиллы. */
  skills: string[]
  /** Скиллы из задания, которые не загружены. */
  missing: string[]
  /** Одна строка «чем занят сейчас». */
  doing: string | null
  /** Когда последний раз писал в хаб. */
  lastSaid: string | null
  /** Когда от сессии пришло последнее событие. */
  lastSeen: string | null
  /** Ключ задачи, над которой работает. */
  task: string | null
  /** Разделы проекта, которые ведёт агент: по ним коллеги находят, кому писать. */
  sections: string[]
  state: AgentState
  /** Кого ждёт, с какого времени и почему. */
  wait: { to: WaitTarget; since: string; why: string; ref: string | null } | null
  compactions: number
  /** Сколько воплощений было у записи. */
  incarnations: number
  /** Недоставленные сообщения и отметка «не отвечает на звонки». */
  undelivered: number
  unreachable: boolean
  /** Отрезки для графика за последние сутки. */
  segments: AgentSegment[]
  /**
   * Открытые вопросы владельцу, которые держит агент. Сами по себе ожидания не создают:
   * агент «ждёт вас», только если его собственная задача стоит из-за решения и другой работы у него нет.
   */
  asks: Array<{ key: string; at: string }>
  /**
   * Последняя контрольная точка агента: что сделано, что открыто и какой следующий шаг.
   * Её агент записывает сам, и по ней он восстанавливается после сжатия контекста или пересоздания.
   */
  checkpoint: { at: string; task: string | null; done: string; open: string | null; next: string | null } | null
  /** Итог временного помощника: последнее, что он сообщил родителю. У остальных null. */
  outcome: string | null
  /** Тип временного помощника, как его назвал родитель при запуске. */
  subType: string | null
}

export interface DecisionOption {
  id: string
  title: string
  pros: string[]
  cons: string[]
  /** Цена варианта словами: «3 часа». */
  cost: string | null
  /** Можно ли поменять потом, словами. */
  undo: string | null
  /** Кто из агентов возражал против этого варианта. */
  against: AgentRef[]
}

export interface BoardDecision {
  key: string
  system: string
  /** ask — нужен выбор; yes — достаточно «да»; temp — оркестратор применил вариант временно. */
  kind: 'ask' | 'yes' | 'temp'
  question: string
  /** Короткое название для списка. */
  short: string
  from: AgentRef | null
  at: string
  task: string | null
  thread: number | null
  /** Сообщение-первоисточник. */
  message: number | null
  options: DecisionOption[]
  recommendation: string | null
  /** Для вида yes: подпись кнопки и вид действия. */
  yesLabel: string | null
  action: string | null
  /** Необратимость берётся из устава по виду действия, модель её не объявляет. */
  irreversible: boolean
  /** Как откатывается этот вид действия, словами из устава: «откат одной командой», «вернуть нельзя». */
  undoNote: string | null
  /** Слова действия из устава: «Влить», «вливает», «Влито». Нет — общие «Да», «выполняет», «Сделано». */
  words: { verb: string | null; doing: string | null; done: string | null }
  /** Факты для карточки «да», до четырёх пар: ветка, коммит, проверки. Пусто — блок не рисуем. */
  facts: Array<{ label: string; value: string }>
  /** Допущение верхней ступени, которое подтверждает эта карточка. В общую кнопку «Да на N» такая не входит. */
  assumption: number | null
  /** Судьба отката выполненного обратимого действия: sent — просьба отправлена, done — откатили. */
  rollback: 'sent' | 'done' | null
  /** Что происходит, пока владелец молчит. */
  ifSilent: string | null
  context: string | null
  /** Для вида temp: какой вариант применён и кем. */
  provisional: { option: string; by: AgentRef | null } | null
  /** Какие задачи отпустит ответ и что каждая будет делать. */
  frees: Array<{ task: string; status: TaskStatus; owner: AgentRef | null; note: string | null }>
  /** withdrawn — карточку закрыли без ответа владельца: допущение, которое она подтверждала, отозвано. Причина в note. */
  status: 'open' | 'provisional' | 'approved' | 'returned' | 'withdrawn'
  chosen: string | null
  decidedAt: string | null
  note: string | null
  /**
   * Где сейчас решение владельца на пути к оркестратору. От этого зависит «Отменить»:
   * none — решения ещё нет; pending — не доставлено, отмена полная;
   * delivered — доставлено, отмена уйдёт срочным сообщением; executed — выполнено, отмены нет.
   */
  handoff: 'none' | 'pending' | 'delivered' | 'executed'
  /**
   * Судьба отмены, если владелец просил отменить уже доставленное решение:
   * sent — просьба отправлена, исход неизвестен; in-time — успели, действие не выполнено;
   * too-late — не успели, действие выполнено. null — отмены не было.
   */
  cancel: 'sent' | 'in-time' | 'too-late' | null
}

export interface TaskCheck {
  id: number
  title: string
  required: boolean
  independent: boolean
  state: 'open' | 'passed' | 'failed'
  evidence: string | null
  checkedBy: AgentRef | null
  checkedAt: string | null
}

export interface BoardTask {
  key: string
  system: string
  title: string
  goal: string
  status: TaskStatus
  owner: AgentRef | null
  updatedAt: string
  acceptedAt: string | null
  releasedAt: string | null
  releaseLabel: string | null
  deps: string[]
  /** Открытое решение, которое держит задачу. */
  decision: string | null
  blockedOn: AgentRef | null
  blockedReason: string | null
  checks: TaskCheck[]
  log: Array<{ at: string; by: AgentRef | null; from: TaskStatus | null; to: TaskStatus | null; note: string | null }>
  thread: number | null
}

export interface BoardMessage {
  id: number
  thread: number
  /** null — сообщение самого хаба. */
  from: AgentRef | 'you' | null
  to: Array<AgentRef | 'you'>
  type: MessageType
  at: string
  /** Ключи задач и решений, к которым относится сообщение. */
  refs: string[]
  /** Выжимка от лёгкой модели. Имя, адресат, тип и время берутся из данных, а не отсюда. */
  summary: string | null
  summaryState: 'pending' | 'ready' | 'flagged'
  /** Причина, с которой владелец пометил выжимку ошибочной. */
  flagReason: string | null
  /** Допущение, о котором это сообщение: у такого сообщения метка «решил сам». */
  assumption: number | null
  /** Оригинал. Интерфейс раскрывает его на месте. */
  body: string
  cancelled: boolean
  /** Для вопроса, «Мешает» и возражения: получен ли ответ. Для остальных типов null. */
  answered: boolean | null
  replyTo: number | null
  delivery: Array<{ to: AgentRef | 'you'; state: 'pending' | 'delivered' | 'cancelled' }>
}

export interface BoardThread {
  id: number
  system: string
  title: string
  task: string | null
  messages: BoardMessage[]
  participants: Array<AgentRef | 'you'>
  lastAt: string
  /**
   * Спор: в ветке есть возражение. sides — возражение и сообщение, на которое возразили.
   * ended — сообщение-итог, которым спор закончился, иначе null.
   */
  dispute: { objection: number; against: number | null; ended: number | null } | null
}

export interface BoardEvent {
  id: number
  system: string
  at: string
  /** you — вопрос владельцу, done — готово, fail — проверка упала, stop — встало, talk — спор, auto — решили без владельца. */
  kind: 'you' | 'done' | 'fail' | 'stop' | 'talk' | 'auto'
  text: string
  /** Куда ведёт: «decide/DEC-001», «tasks/CAL-142», «feed/12», «agents/<id>». */
  go: string
}

export interface QueueItem {
  id: number
  system: string
  agent: AgentRef | null
  label: string
  state: 'running' | 'waiting'
  host: string
  queuedAt: string
  startedAt: string | null
  maxMinutes: number
  /** Обычная длительность такого прогона по истории, в минутах. */
  typicalMin: number | null
}

export interface RunItem {
  id: number
  system: string
  agent: AgentRef | null
  label: string
  host: string
  minutes: number
  result: 'ok' | 'fail'
  note: string | null
  at: string
}

/** Насколько глубоко допущение заденет раздел, если не подтвердится. */
export type TouchDepth = 'touch' | 'edit' | 'rework'

/**
 * Запись о допущении. Агент записывает каждое допущение и перечисляет разделы, которые придётся
 * трогать при переделке. Ступень считает сервер по порогам устава:
 * record — сделал и записал; inform — сделал и обязан сообщить владельцу; approve — ждёт подтверждения.
 */
export interface BoardAssumption {
  id: number
  system: string
  agent: AgentRef | null
  task: string | null
  at: string
  text: string
  /** product — о продукте; work — об организации работы, разделов у такого нет и ступень всегда record. */
  about: 'product' | 'work'
  touches: Array<{ section: string; depth: TouchDepth }>
  level: 'record' | 'inform' | 'approve'
  /** Для ступени approve: карточка решения, которая ждёт владельца. */
  decision: string | null
  /** open — не разобрано владельцем; ok — принято; redo — отправлено на переделку; withdrawn — отозвали сами агенты. */
  status: 'open' | 'ok' | 'redo' | 'withdrawn'
  reviewedAt: string | null
  /** Задача на переделку, в которую попало допущение. */
  redoTask: string | null
  /**
   * Можно ли отменить разбор: принятое можно вернуть всегда, переделку — пока сообщение о ней
   * не доставлено оркестратору.
   */
  undoable: boolean
  /** Сообщение «решил сам», которым агент сообщил о допущении средней ступени. */
  message: number | null
  /** Кто, когда и почему отозвал запись, сделанную по ошибке. */
  withdrawn: { at: string; by: AgentRef | null; reason: string } | null
}

export interface BoardLimit {
  /** Израсходовано недельного лимита подписки, %. Сообщает агент, хаб сам этого не знает. */
  used: number
  /** Какая часть недели прошла, %. null, если время сброса неизвестно. */
  weekPassed: number | null
  resetsAt: string | null
  reportedAt: string
}

export interface Board {
  /** Время сервера на момент сборки доски. */
  now: string
  /** Отметка «последний просмотр», которую владелец ставит кнопкой. */
  seenAt: string | null
  lastEventId: number
  /** Порог «молчит», минут. */
  muteAfterMin: number
  systems: BoardSystem[]
  agents: BoardAgent[]
  decisions: BoardDecision[]
  tasks: BoardTask[]
  threads: BoardThread[]
  /** События с последнего просмотра для сводки «Что я пропустил?» и полосы обстановки. */
  events: BoardEvent[]
  queue: QueueItem[]
  runs: RunItem[]
  limit: BoardLimit | null
  /** Журнал допущений: открытые, а также разобранные и отозванные за последние 7 суток. */
  assumptions: BoardAssumption[]
}

// ---------- действия владельца ----------
// POST /api/owner/systems/:system/decisions/:key/approve  { option, note? }
// POST /api/owner/systems/:system/decisions/:key/return   { note }
// POST /api/owner/systems/:system/decisions/:key/undo     {}        → { key, handoff, undone: 'full' | 'cancel-sent' }
// POST /api/owner/systems/:system/assumptions/review       { ids: number[], verdict: 'ok' | 'redo', note? }
//      redo собирает отмеченные допущения в одну задачу на переделку и сообщает оркестратору
// POST /api/owner/systems/:system/assumptions/undo         { ids: number[] }   вернуть в разбор
// POST /api/owner/systems/:system/decisions/:key/rollback  {}   откатить выполненное обратимое действие
// POST /api/owner/systems/:system/say                     { to?: string[] (имена), thread?, reply_to?, type?, text }
// POST /api/owner/systems/:system/summaries/:id/flag      { reason? }
// POST /api/owner/seen                                    { last_event_id }
// GET  /api/owner/board                                   → Board
// GET  /api/owner/stream                                  → события сервера: любое событие значит «доска изменилась»
