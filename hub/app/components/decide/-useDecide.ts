// Состояние и действия экрана «Требует решения».
// Имя файла начинается с дефиса, чтобы Nuxt не принял его за компонент: по смыслу это composable,
// его место в app/composables.
import { computed, nextTick, watch } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { useRoute, useRouter, useState } from '#imports'
import type { AgentRef, BoardDecision, BoardEvent } from '#shared/board'
import { useBoard } from '~/composables/useBoard'
import { useUi } from '~/composables/useUi'
import { pl } from '~/utils/format'
import type { IconName } from '~/utils/icons'

/** Решение задают система и ключ вместе: в разных системах ключи могут совпадать. */
export interface DecisionRef {
  system: string
  key: string
}
export const uid = (d: DecisionRef): string => `${d.system}/${d.key}`

export const EVENT_ICON: Record<BoardEvent['kind'], IconName> = { you: 'dec', done: 'ok', fail: 'x', stop: 'stop', talk: 'no', auto: 'auto' }
export const EVENT_NAME: Record<BoardEvent['kind'], string> = {
  you: 'вопрос вам',
  done: 'готово',
  fail: 'проверка упала',
  stop: 'встало',
  talk: 'спор',
  auto: 'решили без вас',
}

/** Адрес из данных («tasks/CAL-142») превращаем в маршрут: ключи бывают кириллицей. */
export const goPath = (go: string): string => `/${go.split('/').map(encodeURIComponent).join('/')}`

export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
export const firstWord = (s: string): string => s.split(' ')[0] ?? s

/** Общие слова действия. Ими же сервер подписывает кнопку, когда агент своей подписи не дал. */
const COMMON_WORDS = { verb: 'Да', doing: 'выполняет', done: 'Сделано' }
/** Слова действия для ступеней ответа: «вливает», «Влито». Свои берутся из устава системы, иначе общие. */
export const wordsOf = (d: BoardDecision): { doing: string; done: string } => ({
  doing: d.words.doing ?? COMMON_WORDS.doing,
  done: d.words.done ?? COMMON_WORDS.done,
})
/**
 * Подпись кнопки «да». Допущение подтверждают. У действия первой идёт подпись самой карточки
 * («Удалить 6 папок»), за ней слово из устава («Удалить»), и только потом общее «Да».
 */
export const yesText = (d: BoardDecision): string => {
  if (d.assumption !== null) return 'Подтвердить'
  const own = d.yesLabel?.trim()
  return own && own !== COMMON_WORDS.verb ? own : (d.words.verb ?? COMMON_WORDS.verb)
}
/** Карточка «да» про действие команды. Карточка допущения сюда не входит: за ней нет ни «сделано», ни отката. */
export const isAction = (d: BoardDecision): boolean => d.kind === 'yes' && d.assumption === null
/** Необратимое действие: его спрашиваем дважды. Подтверждение допущения ничего не запускает, второй вопрос ему не нужен. */
export const isHard = (d: BoardDecision): boolean => d.irreversible && d.assumption === null
/** Название внутри кавычек: свои «ёлочки» убираем, чтобы не вкладывать одни в другие. */
const bare = (s: string): string => s.replace(/[«»]/g, '')
export const listNames = (l: string[]): string => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} и ${l.at(-1)}`)

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion:reduce)').matches

async function focusSoon(selector: string): Promise<void> {
  await nextTick()
  document.querySelector<HTMLElement>(selector)?.focus()
}
const rowSelector = (d: DecisionRef): string => `[data-k="q-${CSS.escape(uid(d))}"]`

let sureTimer: ReturnType<typeof setTimeout> | null = null
/** Последнее уведомление с «Отменить»: по нему узнаём, что отмена на экране уже устарела. */
let lastUndo: { ids: string[]; text: string } | null = null

export function useDecide() {
  const { board, inSys, name, decision, thread, approve, giveBack, undo, rollback } = useBoard()
  const { toast, showToast, hideToast, openOriginals } = useUi()
  const route = useRoute()
  const router = useRouter()

  /** Выбранный, но ещё не утверждённый вариант по каждому решению. */
  const picked = useState<Record<string, string>>('decide-picked', () => ({}))
  /** У какого решения раскрыта форма «Вернуть на уточнение». */
  const backFor = useState<string | null>('decide-back', () => null)
  /** Какое необратимое действие ждёт второго нажатия. */
  const sure = useState<string | null>('decide-sure', () => null)
  const busy = useState<boolean>('decide-busy', () => false)
  /** Последнее действие было с клавиатуры: тогда фокус ведём сами, а перестановки не анимируем. */
  const kb = useState<boolean>('decide-kb', () => false)

  const now = computed(() => board.value?.now ?? new Date().toISOString())
  /** С какого момента владелец не смотрел. Пока отметки нет, отсчёт идёт от первого непросмотренного события. */
  const since = computed(() => {
    const first = (board.value?.events ?? []).reduce<string | null>((min, e) => (!min || Date.parse(e.at) < Date.parse(min) ? e.at : min), null)
    return board.value?.seenAt ?? first ?? now.value
  })

  const decisions = computed(() => (board.value?.decisions ?? []).filter(inSys))
  const groups = computed(() => {
    const open = decisions.value.filter((d) => d.status === 'open' || d.status === 'provisional')
    return {
      ask: open.filter((d) => d.kind === 'ask').sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
      // Допущения, которые ждут подтверждения, стоят первыми: за ними не начатая работа.
      yes: open.filter((d) => d.kind === 'yes').sort((a, b) => Number(b.assumption !== null) - Number(a.assumption !== null)),
      temp: open.filter((d) => d.kind === 'temp'),
      back: decisions.value.filter((d) => d.status === 'returned'),
      done: decisions.value.filter((d) => d.status === 'approved'),
    }
  })
  /** Очередь на разбор в том порядке, в каком её видит владелец. */
  const queue = computed(() => [...groups.value.ask, ...groups.value.yes, ...groups.value.temp])
  /** Обратимые «да», на которые можно ответить разом. Необратимое и допущения сюда не входят никогда. */
  const soft = computed(() => groups.value.yes.filter((d) => isAction(d) && !d.irreversible))

  const routeDecision = computed(() => {
    const id = route.params.id
    if (typeof id !== 'string' || !id) return undefined
    const same = (board.value?.decisions ?? []).filter((d) => d.key === id)
    return same.find((d) => d.system === route.query.s) ?? same.find(inSys) ?? same[0]
  })
  /** Открытая карточка: из адреса, а если адрес пуст или решение не из выбранной системы — первая в очереди. */
  const current = computed(() => {
    const d = routeDecision.value
    return d && inSys(d) ? d : (queue.value[0] ?? null)
  })

  /** Адрес карточки. Систему дописываем, только когда один ключ есть в двух системах. */
  const pathOf = (d: DecisionRef): RouteLocationRaw => {
    const clash = (board.value?.decisions ?? []).some((x) => x.key === d.key && x.system !== d.system)
    return { path: `/decide/${encodeURIComponent(d.key)}`, query: clash ? { s: d.system } : undefined }
  }
  const eventPath = (e: BoardEvent): RouteLocationRaw => {
    const [section, ...rest] = e.go.split('/')
    return section === 'decide' && rest.length ? pathOf({ system: e.system, key: rest.join('/') }) : goPath(e.go)
  }

  const orchestrator = (system: string): AgentRef | null => board.value?.systems.find((s) => s.id === system)?.orchestrator ?? null
  const orchName = (d: { system: string }): string => {
    const o = orchestrator(d.system)
    return o ? name(o) : 'оркестратор'
  }

  /** Вариант, который оркестратор применил временно. */
  const applied = (d: BoardDecision): string | null => d.provisional?.option ?? null
  /** Что утвердит главная кнопка: выбор владельца, иначе применённый вариант или совет команды. */
  const choice = (d: BoardDecision): string | null => {
    const k = picked.value[uid(d)] ?? (d.kind === 'temp' ? applied(d) : d.recommendation)
    return k && d.options.some((o) => o.id === k) ? k : null
  }
  const pick = (d: BoardDecision, option: string): void => {
    picked.value = { ...picked.value, [uid(d)]: option }
  }

  /** Каким ответом закрыто решение, словами. */
  const resultText = (d: BoardDecision): string => {
    if (d.kind === 'yes') return `${d.assumption !== null ? 'Подтвердили' : 'Разрешили'}: ${d.short}`
    if (d.kind === 'temp') return d.chosen && d.chosen !== applied(d) ? `Переиграли на «${d.chosen}»` : 'Оставили как есть'
    return `Утвердили «${d.chosen ?? ''}»`
  }

  // ---------- действия ----------

  async function run(fn: () => Promise<void>): Promise<void> {
    if (busy.value) return
    busy.value = true
    try {
      await fn()
    } catch (e) {
      showToast((e as Error).message)
    } finally {
      busy.value = false
    }
  }

  /** После ответа открываем следующий вопрос и даём отменить сделанное. */
  async function finish(from: BoardDecision | null, text: string, done: DecisionRef[]): Promise<void> {
    const next = queue.value.find((d) => !from || uid(d) !== uid(from)) ?? null
    backFor.value = null
    sure.value = null
    await router.replace(next ? pathOf(next) : '/decide')
    if (kb.value) await focusSoon(next ? rowSelector(next) : '#view h1')
    const refs = done.map(({ system, key }) => ({ system, key }))
    lastUndo = { ids: refs.map(uid), text }
    showToast(text, () => cancel(refs))
  }

  /** Утверждает выбранный вариант. У временного решения тот же вариант значит «оставить». */
  function primary(d: BoardDecision): void {
    const k = choice(d)
    if (!k || d.kind === 'yes' || d.status === 'approved' || d.cancel === 'sent') return
    if (d.kind === 'temp' && k === applied(d)) return keep(d)
    const o = orchName(d)
    void run(async () => {
      await approve(d, k)
      await finish(d, d.kind === 'temp' ? `Переиграли на «${k}». Передаём: ${o}.` : `Утвердили «${k}». Передаём: ${o}.`, [d])
    })
  }

  function keep(d: BoardDecision): void {
    const k = applied(d)
    if (!k) return
    void run(async () => {
      await approve(d, k)
      await finish(d, `Оставили: ${d.short.toLowerCase()}.`, [d])
    })
  }

  /** У «да» вариантов нет, сервер записывает ответ сам. Если варианты всё же есть, идём по совету команды. */
  const yesOption = (d: BoardDecision): string => (d.options.length ? (d.recommendation ?? d.options[0]!.id) : 'yes')

  function yes(d: BoardDecision): void {
    // Необратимое спрашиваем второй раз. Вопрос держится пять секунд.
    if (isHard(d) && sure.value !== uid(d)) {
      sure.value = uid(d)
      if (sureTimer) clearTimeout(sureTimer)
      sureTimer = setTimeout(() => {
        if (sure.value === uid(d)) sure.value = null
      }, 5000)
      return
    }
    const o = orchName(d)
    void run(async () => {
      await approve(d, yesOption(d))
      await finish(d, `${resultText(d)}. Передаём: ${o}.`, [d])
    })
  }

  /** Все обратимые «да» разом. */
  const allYes = (): Promise<void> =>
    run(async () => {
      const l = soft.value
      for (const d of l) await approve(d, yesOption(d))
      await finish(null, `Разрешили ${l.length} ${pl(l.length, 'действие', 'действия', 'действий')}. Передаём оркестраторам.`, l)
    })

  const allKeep = (): Promise<void> =>
    run(async () => {
      const l = groups.value.temp.filter((d) => applied(d))
      for (const d of l) await approve(d, applied(d)!)
      await finish(null, `Подтвердили ${l.length} ${pl(l.length, 'решение', 'решения', 'решений')} команды.`, l)
    })

  /** Возврат на уточнение. У допущения это ответ «не так»: агент сразу делает по словам владельца. */
  const sendBack = (d: BoardDecision, note: string): Promise<void> => {
    const text = d.assumption !== null ? `Ответ отправлен. ${name(d.from)} сделает по-вашему.` : `Вернули. ${orchName(d)} уточнит, вас это больше не ждёт.`
    return run(async () => {
      await giveBack(d, note)
      await finish(d, text, [d])
    })
  }

  async function cancelOne(ref: DecisionRef): Promise<{ text: string; sent: boolean; failed: boolean } | null> {
    // Берём решение с доски заново: пока висело уведомление, ответ мог уйти дальше.
    const d = decision(ref.system, ref.key)
    if (!d) return null
    if (d.handoff === 'executed') return { text: `Уже выполнено: ${d.short}.`, sent: false, failed: true }
    const o = orchName(d)
    try {
      const { undone } = await undo(d)
      if (undone === 'full') return { text: `Отменили: ${d.short}. ${o} этого ответа не увидит.`, sent: false, failed: false }
      const text =
        d.status === 'returned'
          ? `Отмена отправлена: ${d.short}. ${o} ответит, удалось ли остановить.`
          : `Отмена отправлена, действие могло начаться: ${d.short}.`
      return { text, sent: true, failed: false }
    } catch (e) {
      return { text: (e as Error).message, sent: false, failed: true }
    }
  }

  /** Отмена ответа владельца. Что она значит, решает сервер по ступени ответа. */
  const cancel = (refs: DecisionRef[]): Promise<void> =>
    run(async () => {
      const results: Array<{ text: string; sent: boolean; failed: boolean }> = []
      for (const r of refs) {
        const x = await cancelOne(r)
        if (x) results.push(x)
      }
      const first = refs[0]
      if (!first || !results.length) return
      await router.replace(pathOf(first))
      if (kb.value) await focusSoon(rowSelector(first))
      lastUndo = null
      const failed = results.find((r) => r.failed)
      if (results.length < 2 || failed) return showToast((failed ?? results[0]!).text)
      showToast(
        `Отменили сразу ${results.length}. ${results.some((r) => r.sent) ? 'Часть уже могла начаться.' : 'Оркестраторы этих ответов не увидят.'}`,
      )
    })

  /** Откат выполненного обратимого действия. Просьбу оркестратору отправляет сервер, её судьба приходит с доской. */
  const roll = (d: BoardDecision): Promise<void> =>
    run(async () => {
      await rollback(d)
      showToast(`Откат отправлен: ${orchName(d)}.`)
    })

  /** Показывает сообщение, с которого начался вопрос, и раскрывает его оригинал. Нет на экране — ведёт в ветку. */
  async function source(d: BoardDecision): Promise<void> {
    const t = thread(d.thread)
    if (!t) return
    const m = d.message ?? t.messages.find((x) => x.refs.includes(d.key))?.id ?? t.messages.at(-1)?.id
    if (m !== undefined) {
      openOriginals.value = { ...openOriginals.value, [m]: true }
      await nextTick()
    }
    const el = m === undefined ? undefined : [...document.querySelectorAll<HTMLElement>(`[id="m-${m}"]`)].find((x) => x.offsetParent)
    if (!el) {
      await router.push(`/feed/${t.id}`)
      return
    }
    el.scrollIntoView({ block: 'nearest', behavior: kb.value || reducedMotion() ? 'auto' : 'smooth' })
    el.classList.add('hit')
    setTimeout(() => el.classList.remove('hit'), 1600)
    el.querySelector<HTMLElement>('.mf .lk')?.focus({ preventScroll: true })
  }

  /**
   * Ступени ответа приходят с доской, а не по таймеру, как в макете. Здесь ловим переходы:
   * ответ дошёл до оркестратора (полной отмены больше нет) и исход просьбы об отмене.
   * Вызывается один раз, со страницы.
   */
  function watchHandoff(): void {
    watch(
      () => board.value?.decisions,
      (after, before) => {
        if (!after || !before) return
        const old = new Map(before.map((d) => [uid(d), d]))
        for (const d of after) {
          const was = old.get(uid(d))
          if (!was) continue
          if (was.cancel === 'sent' && d.cancel === 'too-late') {
            showToast(`Остановить не успели: ${d.short}.${d.status === 'approved' && isAction(d) && !d.irreversible ? ' Можно откатить.' : ''}`)
          } else if (was.cancel === 'sent' && d.cancel === 'in-time') {
            showToast(`${orchName(d)}: остановлено. Вопрос «${bare(d.short)}» снова ждёт вас.`)
          } else if (was.handoff === 'pending' && d.handoff === 'delivered' && lastUndo?.ids.includes(uid(d))) {
            if (!toast.value?.undo || toast.value.text !== lastUndo.text) continue
            const owners = [...new Set(d.frees.flatMap((f) => (f.owner ? [name(f.owner)] : [])))]
            if (lastUndo.ids.length === 1 && owners.length) {
              showToast(`${orchName(d)} получает ответ. ${pl(owners.length, 'Продолжает', 'Продолжают', 'Продолжают')} ${listNames(owners)}.`)
            } else hideToast()
            lastUndo = null
          }
        }
      },
    )
  }

  return {
    now,
    since,
    picked,
    backFor,
    sure,
    busy,
    kb,
    groups,
    queue,
    soft,
    routeDecision,
    current,
    pathOf,
    eventPath,
    orchName,
    applied,
    choice,
    pick,
    resultText,
    primary,
    keep,
    yes,
    allYes,
    allKeep,
    sendBack,
    cancel,
    roll,
    source,
    watchHandoff,
  }
}
