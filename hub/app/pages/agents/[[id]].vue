<script setup lang="ts">
import type { BoardAgent } from '#shared/board'

// Экран «Агенты»: слева график по времени, справа карточка выбранного агента
// или справка временного помощника. Пока никто не назвался хабу — пустое состояние.
// Повторяет vAgents из принятого макета (docs/design/mockup.js).
const { board, sys, inSys, agent, setSystem } = useBoard()
const route = useRoute()

const range = ref<'day' | 'gone'>('day')

/**
 * Агенты в порядке обхода дерева: родитель, сразу под ним все, кого он завёл.
 * Системы идут в порядке доски. Агент, чьего родителя на доске нет, встаёт корнем, чтобы не пропасть.
 */
const rows = computed(() => {
  const all = board.value?.agents ?? []
  const known = new Set(all.map((a) => a.id))
  const hasParent = (a: BoardAgent): boolean => Boolean(a.parent && a.parent !== a.id && known.has(a.parent))
  const kids = new Map<string, BoardAgent[]>()
  for (const a of all) {
    if (a.parent && hasParent(a)) kids.set(a.parent, [...(kids.get(a.parent) ?? []), a])
  }
  const systems = (board.value?.systems ?? []).map((s) => s.id)
  const rank = (a: BoardAgent): number => (systems.includes(a.system) ? systems.indexOf(a.system) : systems.length)

  const out: Array<{ agent: BoardAgent; level: number }> = []
  const walk = (a: BoardAgent, level: number): void => {
    out.push({ agent: a, level })
    for (const k of kids.get(a.id) ?? []) walk(k, level + 1)
  }
  all
    .filter((a) => inSys(a) && !hasParent(a))
    .sort((x, y) => rank(x) - rank(y))
    .forEach((a) => walk(a, 0))
  return out
})

const routeId = computed(() => {
  const id = route.params.id
  return typeof id === 'string' && id ? id : null
})

// Выбран агент из адреса. Если его нет или он из другой системы — первый, кто ждёт владельца, иначе первый в списке.
const current = computed<BoardAgent | null>(() => {
  const picked = routeId.value ? rows.value.find((r) => r.agent.id === routeId.value)?.agent : undefined
  return picked ?? (rows.value.find((r) => r.agent.state === 'you') ?? rows.value[0])?.agent ?? null
})

// Система и выбранный агент связаны в обе стороны, как в макете.
// Владелец сам сменил систему — выбор агента сбрасывается. Этот наблюдатель стоит первым,
// чтобы увидеть и переключение, которое ниже делает сам экран, и снять с него отметку.
let ownSwitch = false
watch(sys, () => {
  if (ownSwitch) ownSwitch = false
  else if (routeId.value) void navigateTo('/agents', { replace: true })
})
// Открыли агента другой системы — переключаемся на его систему.
watch(
  routeId,
  (id) => {
    const a = agent(id)
    if (a && sys.value !== 'all' && a.system !== sys.value) {
      ownSwitch = true
      setSystem(a.system)
    }
  },
  { immediate: true },
)

// При смене агента карточка показывается с начала.
const side = ref<HTMLElement | null>(null)
watch(
  () => current.value?.id,
  () => {
    if (side.value) side.value.scrollTop = 0
  },
)

// Пришли из другого раздела — фокус на заголовок экрана, как в макете. При первой загрузке фокус не трогаем.
onMounted(() => {
  const cameFrom = (window.history.state as { back?: string | null } | null)?.back
  if (cameFrom) document.querySelector<HTMLElement>('#view h1')?.focus()
})
</script>

<template>
  <div v-if="rows.length" class="cols agn">
    <AgentsChart v-model:range="range" :rows="rows" :current="current" />
    <aside ref="side" class="pane side ac">
      <template v-if="current">
        <AgentsSubNote v-if="current.kind === 'sub'" :key="`sub-${current.id}`" :agent="current" />
        <AgentsCard v-else :key="current.id" :agent="current" />
      </template>
    </aside>
  </div>
  <!-- Пустое состояние из макета: в системе ещё никто не назвался. -->
  <div v-else class="cols one">
    <main id="main" class="sheet">
      <div class="dc none">
        <h1 tabindex="-1">На связи никого</h1>
        <p class="ctx">Агент появится на графике, как только назовёт себя хабу. Первым это делает оркестратор, остальных запускает он.</p>
      </div>
    </main>
  </div>
</template>
