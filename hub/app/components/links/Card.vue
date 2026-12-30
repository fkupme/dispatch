<script setup lang="ts">
import type { AgentRef, BoardAgent } from '#shared/board'
import { decidePath } from '../agents/-asks'
import { type NodeId, linksPath, stateAt, stateTitle } from './-model'
import type { StateAt } from './-model'
import { useLinks } from './-useLinks'

// Короткая сводка выбранного агента: состояние, с кем говорит за час, родство.
// Повторяет lcard из принятого макета (docs/design/mockup.js). Полная карточка живёт на экране «Агенты».
const props = defineProps<{ agent: BoardAgent }>()
const { agent: find, name } = useBoard()
const { nodes, talks, shown, sideMoment, clearSelection } = useLinks()

const a = computed(() => props.agent)
const t = computed(() => sideMoment.value.t)
const live = computed(() => sideMoment.value.live)
const state = computed<StateAt>(() => {
  const node = nodes.value.find((x) => x.id === a.value.id)
  return (node && stateAt(node, sideMoment.value)) ?? { kind: 'end', since: t.value }
})
/** На эту минуту агента ещё не было. */
const unborn = computed(() => {
  const node = nodes.value.find((x) => x.id === a.value.id)
  return Boolean(node && !stateAt(node, sideMoment.value))
})

/** С кем говорил за последний час и сколько раз, самые частые первыми. */
const partners = computed(() => {
  const count = new Map<NodeId, number>()
  for (const m of talks.value) {
    if (m.at > t.value || m.at <= t.value - 60 || (m.from !== a.value.id && m.to !== a.value.id)) continue
    const other = m.from === a.value.id ? m.to : m.from
    count.set(other, (count.get(other) ?? 0) + 1)
  }
  return [...count].sort((x, y) => y[1] - x[1]).map(([id, n]) => ({ id, n, known: id !== 'you' && Boolean(find(id)) }))
})
const kids = computed(() => shown.value.filter((x) => x.parent === a.value.id))

const how = (inherit: BoardAgent['inherit']): string => (inherit === 'fork' ? 'с памятью' : inherit === 'brief' ? 'с чистым брифом' : '')
const parentNote = computed(() => ['завёл', how(a.value.inherit)].filter(Boolean).join(', '))
/** Ставит точку в конце фразы, если автор её не поставил. */
const sentence = (text: string): string => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`)
const label = (id: AgentRef): string => (id === 'you' ? 'Вы' : name(id))
</script>

<template>
  <section class="ah">
    <UiFace :who="a.id" />
    <div>
      <h2>{{ a.name }}</h2>
      <p>{{ a.role }}</p>
    </div>
  </section>
  <section class="now" :class="`b-${state.kind}`">
    <p><UiLamp :state="state.kind" /><b>{{ unborn ? 'Ещё не появился' : stateTitle(state, t) }}</b></p>
    <template v-if="live">
      <p v-if="a.doing">{{ a.doing }}</p>
      <p v-if="a.wait" class="gl">
        <NuxtLink v-if="a.wait.to === 'you'" class="bt you" :to="a.wait.ref ? decidePath(a.system, a.wait.ref) : '/decide'">Ответить: {{ a.wait.why }}</NuxtLink>
        <template v-else-if="a.wait.to === 'queue'">{{ sentence(a.wait.why) }}</template>
        <template v-else>Держит {{ name(a.wait.to) }}: {{ sentence(a.wait.why) }}</template>
      </p>
    </template>
  </section>
  <section><NuxtLink class="bt" :to="`/agents/${encodeURIComponent(a.id)}`">Открыть карточку агента</NuxtLink></section>
  <section>
    <h3>Говорит за последний час</h3>
    <template v-for="p in partners" :key="p.id">
      <NuxtLink v-if="p.known" class="mini lp" :to="linksPath(p.id)"><b>{{ label(p.id) }}</b><span>{{ p.n }}</span></NuxtLink>
      <p v-else class="lp"><b>{{ label(p.id) }}</b><span>{{ p.n }}</span></p>
    </template>
    <p v-if="!partners.length" class="gl">Ни с кем.</p>
  </section>
  <section v-if="a.parent || kids.length">
    <h3>Родство</h3>
    <NuxtLink v-if="a.parent" class="mini" :to="linksPath(a.parent)"><b>{{ name(a.parent) }}</b><small>{{ parentNote }}</small></NuxtLink>
    <NuxtLink v-for="k in kids" :key="k.id" class="mini" :to="linksPath(k.id)">
      <b>{{ k.name }}</b><small>{{ k.kind === 'sub' ? 'помощник' : how(k.inherit) }}</small>
    </NuxtLink>
  </section>
  <button class="lk" type="button" @click="clearSelection">Вернуться к общей картине</button>
</template>
