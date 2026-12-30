<script lang="ts">
import type { AgentRef, BoardDecision, BoardTask, TaskStatus } from '#shared/board'

// Правила про задачу, которые нужны и списку, и карточке, и экрану очередей. Лежат в одном месте, чтобы не разойтись.

/** Адрес карточки задачи. Ключи задач разных систем могут совпасть, поэтому система всегда идёт в адресе. */
export const taskTo = (t: { system: string; key: string }) => ({
  path: `/tasks/${encodeURIComponent(t.key)}`,
  query: { s: t.system },
})

/** Последняя запись журнала о переходе задачи в это состояние. */
function lastMove(t: BoardTask, to: TaskStatus): BoardTask['log'][number] | null {
  return t.log.reduce<BoardTask['log'][number] | null>(
    (best, l) => (l.to === to && (!best || Date.parse(l.at) > Date.parse(best.at)) ? l : best),
    null,
  )
}

/** Кто держит задачу в состоянии «Стоит», с какого времени и что нужно. */
export interface TaskHold {
  to: AgentRef | 'you'
  since: string
  why: string | null
  /** Решение, которого ждут от владельца. */
  decision: string | null
}

export function holdOf(t: BoardTask): TaskHold | null {
  if (t.status !== 'BLOCKED') return null
  // Открытое решение важнее записи «кого ждём»: пока владелец не ответил, задача стоит из-за него.
  const to = t.decision ? 'you' : t.blockedOn
  if (!to) return null
  return { to, since: lastMove(t, 'BLOCKED')?.at ?? t.updatedAt, why: t.blockedReason, decision: t.decision }
}

/**
 * Чего ждёт принятая, но не выпущенная задача. Отдельного поля нет, выводим: есть открытая карточка «да» —
 * ждёт слова владельца (слово действия берём из устава, нет его — общее «да»), иначе ждёт выпуска.
 * decision — карточка, на которую ведёт ссылка.
 */
export function releaseWait(t: BoardTask, decisions: BoardDecision[]): { text: string; decision: string | null } {
  const d = decisions.find(
    (x) => x.system === t.system && x.kind === 'yes' && x.status === 'open' && (x.task === t.key || x.key === t.decision),
  )
  return d
    ? { text: `Ждёт вашего «${(d.words.verb ?? 'да').toLowerCase()}»`, decision: d.key }
    : { text: 'Ждёт выпуска', decision: null }
}
</script>

<script setup lang="ts">
import { knotOf } from '~/components/queues/-wait'
import { AGENT_STATE, dur, minutesBetween, pl, when } from '~/utils/format'

// Карточка задачи: линия состояний, почему стоит, проверки с доказательствами, допущения,
// кто отвечает и что от неё зависит.
const props = defineProps<{ task: BoardTask }>()
const { board, sys, agent, task: findTask, thread, name, systemName, rootOf } = useBoard()

const t = computed(() => props.task)
const now = computed(() => board.value?.now ?? t.value.updatedAt)
const owner = computed(() => agent(t.value.owner))

const hold = computed(() => {
  const h = holdOf(t.value)
  if (!h) return null
  const holder = h.to === 'you' ? undefined : agent(h.to)
  return {
    ...h,
    head: `${h.to === 'you' ? 'Стоит из-за вас' : `Держит ${name(h.to)}`}, ${dur(minutesBetween(h.since, now.value))}.`,
    need: h.why ? ` Нужно: ${h.why.replace(/[.\s]+$/, '')}.` : '',
    // Держит коллега, но сам он ждёт владельца: без ответа владельца задача не поедет.
    // Либо его цепочка упирается в круг ожидания, и тогда сама она не разойдётся.
    chain: !holder
      ? ''
      : rootOf(holder) === 'you'
        ? ' Эта цепочка заканчивается на вас.'
        : knotOf(holder, agent)
          ? ' Там ждут друг друга.'
          : '',
    answerTo: h.decision ? `/decide/${encodeURIComponent(h.decision)}` : '/decide',
  }
})

const staleWhy = computed(() => lastMove(t.value, 'STALE')?.note ?? '')

const accepted = computed(() => {
  if (t.value.releasedAt) return { head: 'Выпущено.', tail: t.value.releaseLabel ? ` ${t.value.releaseLabel}.` : '' }
  const waits = releaseWait(t.value, board.value?.decisions ?? []).text
  const lies = dur(minutesBetween(t.value.acceptedAt ?? t.value.updatedAt, now.value))
  return { head: 'Принято, но не выпущено.', tail: ` ${waits}. Лежит ${lies}.` }
})

const checksNote = computed(() => {
  const passed = t.value.checks.filter((c) => c.state === 'passed').length
  const orchestrator = board.value?.systems.find((s) => s.id === t.value.system)?.orchestrator
  if (!t.value.checks.length) return `Ещё не назначены${orchestrator ? `, это сделает ${name(orchestrator)}` : ''}`
  return `${passed} из ${t.value.checks.length} пройдено.${orchestrator ? ` Назначил ${name(orchestrator)}` : ''}`
})

/** Решения по этой задаче, на которые владелец ещё не ответил. */
const asks = computed(() =>
  (board.value?.decisions ?? []).filter(
    (d) =>
      d.system === t.value.system &&
      (d.task === t.value.key || d.key === t.value.decision) &&
      (d.status === 'open' || d.status === 'provisional'),
  ),
)

const needs = computed(() => t.value.deps.map((key) => ({ key, task: findTask(t.value.system, key) })))
const dependents = computed(() =>
  (board.value?.tasks ?? []).filter((x) => x.system === t.value.system && x.deps.includes(t.value.key)),
)

const talk = computed(
  () =>
    thread(t.value.thread) ??
    board.value?.threads.find(
      (th) => th.system === t.value.system && (th.task === t.value.key || th.messages.some((m) => m.refs.includes(t.value.key))),
    ),
)
const talkNote = computed(() => {
  const th = talk.value
  if (!th) return ''
  const n = th.messages.length
  return `${n} ${pl(n, 'сообщение', 'сообщения', 'сообщений')}, последнее в ${when(th.lastAt, now.value)}`
})
</script>

<template>
  <div class="tc">
    <header class="dh">
      <p class="dm">
        <span v-if="sys === 'all'" class="sysn">{{ systemName(t.system) }}</span><span>{{ t.key }}</span><code>{{ t.status }}</code>
      </p>
      <h1 tabindex="-1">{{ t.title }}</h1>
      <p class="ctx">{{ t.goal }}</p>
    </header>

    <TasksTrack :status="t.status" />

    <div v-if="hold" class="blk" :class="{ you: hold.to === 'you' }">
      <UiLamp :state="hold.to === 'you' ? 'you' : 'wait'" />
      <p>
        <b>{{ hold.head }}</b>{{ hold.need }}{{ hold.chain }}
      </p>
      <NuxtLink v-if="hold.to === 'you'" class="bt you" :to="hold.answerTo">Ответить</NuxtLink>
      <NuxtLink v-else class="bt" :to="`/agents/${encodeURIComponent(hold.to)}`">Открыть агента</NuxtLink>
    </div>
    <div v-if="t.status === 'STALE'" class="blk">
      <UiLamp state="idle" />
      <p>
        <b>Больше не нужна.</b> {{ staleWhy }}
      </p>
    </div>
    <div v-if="t.status === 'ACCEPTED'" class="blk">
      <UiLamp state="work" />
      <p>
        <b>{{ accepted.head }}</b>{{ accepted.tail }}
      </p>
    </div>

    <div class="tg">
      <section>
        <header class="sh">
          <h2>Проверки</h2>
          <p>{{ checksNote }}</p>
        </header>
        <TasksChecks :checks="t.checks" />
        <TasksAssumptions :task="t" />
        <template v-if="asks.length">
          <header class="sh"><h2>Ждёт вас</h2></header>
          <NuxtLink
            v-for="d in asks"
            :key="d.key"
            class="mini"
            :class="{ you: d.kind !== 'temp' }"
            :to="`/decide/${encodeURIComponent(d.key)}`"
          >
            <b>{{ d.question }}</b>
            <small>{{ d.kind === 'temp' ? 'решили без вас, подтвердите' : `ждёт ${dur(minutesBetween(d.at, now))}` }}</small>
          </NuxtLink>
        </template>
      </section>

      <section class="tr2">
        <h3>Отвечает</h3>
        <NuxtLink v-if="owner" class="mini pp" :to="`/agents/${encodeURIComponent(owner.id)}`">
          <UiFace :who="owner.id" /><b>{{ owner.name }}</b><small><UiLamp :state="owner.state" />{{ AGENT_STATE[owner.state] }}</small>
        </NuxtLink>
        <p v-else-if="t.owner" class="gl">{{ name(t.owner) }}</p>
        <p v-else class="gl">{{ t.status === 'READY' ? 'Никто не взял. Все зависимости готовы.' : 'Ещё не назначено.' }}</p>

        <h3>Нужны до неё</h3>
        <template v-for="n in needs" :key="n.key">
          <NuxtLink v-if="n.task" class="mini" :to="taskTo(n.task)"><b>{{ n.task.title }}</b><UiStatusTag :status="n.task.status" /></NuxtLink>
          <p v-else class="gl">{{ n.key }}</p>
        </template>
        <p v-if="!needs.length" class="gl">Ничего.</p>

        <h3>Ждут её</h3>
        <NuxtLink v-for="x in dependents" :key="x.key" class="mini" :to="taskTo(x)"><b>{{ x.title }}</b><UiStatusTag :status="x.status" /></NuxtLink>
        <p v-if="!dependents.length" class="gl">Никто.</p>

        <template v-if="talk">
          <h3>Разговор</h3>
          <NuxtLink class="mini" :to="`/feed/${talk.id}`"><b>{{ talk.title }}</b><small>{{ talkNote }}</small></NuxtLink>
        </template>
      </section>
    </div>
  </div>
</template>
