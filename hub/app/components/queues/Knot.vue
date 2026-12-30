<script setup lang="ts">
import type { BoardAgent } from '#shared/board'
import { dur } from '~/utils/format'

// Круг ожидания: агенты ждут друг друга и сами не разойдутся. Блок чёрный, оранжевого здесь нет:
// сначала разбирается оркестратор, владельцу достаточно его попросить.
const props = defineProps<{
  /** Участники круга по порядку ожидания, первым тот, кто ждёт дольше всех. */
  ring: BoardAgent[]
  /** Кто стоит следом за кругом, сам в него не входя. */
  tail: BoardAgent[]
}>()
const { board, offline, agent, task, say } = useBoard()
const { showToast } = useUi()
const router = useRouter()

const system = computed(() => props.ring[0]?.system ?? '')
const orchestrator = computed(() => agent(board.value?.systems.find((s) => s.id === system.value)?.orchestrator))

/** Круг замкнулся, когда встал последний из участников: с этого времени ждут все. */
const lasts = computed(() => {
  const now = board.value?.now
  if (!now) return ''
  const closed = props.ring.reduce((latest, a) => Math.max(latest, a.wait ? Date.parse(a.wait.since) : 0), 0)
  return closed ? dur((Date.parse(now) - closed) / 60000) : ''
})

const listed = (l: string[]): string => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} и ${l.at(-1)}`)

const sending = ref(false)
/** Готовая просьба уходит оркестратору в ветку задачи того, кто ждёт дольше всех. После отправки открываем эту ветку. */
async function ask(): Promise<void> {
  const to = orchestrator.value
  const first = props.ring[0]
  if (!to || !first || sending.value) return
  sending.value = true
  try {
    const sent = await say(system.value, {
      to: [to.name],
      thread: task(first.system, first.task)?.thread ?? undefined,
      text: `${listed(props.ring.map((a) => `«${a.name}»`))} ждут друг друга. Решите, кто уступает, и скажите ${props.ring.length === 2 ? 'обоим' : 'всем'}.`,
    })
    showToast(`Отправлено: ${to.name}.`)
    await router.push(`/feed/${sent.thread}`)
  } catch (e) {
    showToast((e as Error).message)
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <section class="knot" aria-label="Круг ожидания">
    <header>
      <UiIc name="stop" />
      <div>
        <h2>{{ ring.length === 2 ? 'Ждут друг друга' : 'Ждут по кругу' }} {{ lasts }}</h2>
        <p>Сами не разойдутся: кому-то надо уступить.</p>
      </div>
      <button class="bt" type="button" :disabled="offline || sending || !orchestrator" @click="ask">Попросить: {{ orchestrator?.name ?? 'оркестратора ещё нет' }}</button>
    </header>
    <div class="rg" :style="{ '--k': ring.length }">
      <NuxtLink v-for="a in ring" :key="a.id" class="wn" :to="`/agents/${encodeURIComponent(a.id)}`">
        <b>{{ a.name }}</b><small>ждёт: {{ a.wait?.why }}</small>
      </NuxtLink>
    </div>
    <p v-if="tail.length" class="tl2">
      Следом стоят:
      <template v-for="(a, i) in tail" :key="a.id">{{ i ? ', ' : '' }}<NuxtLink class="lk" :to="`/agents/${encodeURIComponent(a.id)}`">{{ a.name }}</NuxtLink></template>
    </p>
  </section>
</template>
