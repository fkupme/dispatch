<script setup lang="ts">
import type { AgentRef } from '#shared/board'
import { dur, when } from '~/utils/format'
import { type NodeId, clockOf, linksPath, stands, stateAt } from './-model'
import { useLinks } from './-useLinks'

// Боковая панель, пока никто не выбран: кто стоит дольше всех и последние сообщения.
// Повторяет lside из принятого макета (docs/design/mockup.js).
const { board, name } = useBoard()
const { nodes, messages, sideMoment } = useLinks()

const TOP = 4
const LAST = 7
const t = computed(() => sideMoment.value.t)
const live = computed(() => sideMoment.value.live)

const standing = computed(() =>
  nodes.value
    .flatMap((a) => {
      const z = stateAt(a, sideMoment.value)
      return z && stands(z.kind) ? [{ a, z }] : []
    })
    .sort((x, y) => x.z.since - y.z.since),
)
const past = computed(() => messages.value.filter((m) => m.at <= t.value))
const last = computed(() => past.value.slice(-LAST).reverse())
/** Сколько минут никто не пишет. */
const quiet = computed(() => t.value - (past.value.at(-1)?.at ?? t.value))

const sender = (id: NodeId | null): string => (id === 'you' ? 'Вы' : id === null ? 'Хаб' : name(id))
const receivers = (ids: AgentRef[]): string => ids.map((id) => name(id)).join(', ')
const timeOf = (m: { at: number; iso: string }): string => (live.value && t.value - m.at < 1 ? 'сейчас' : when(m.iso, board.value?.now ?? m.iso))
</script>

<template>
  <section>
    <h3>Стоят дольше всех</h3>
    <NuxtLink v-for="{ a, z } in standing.slice(0, TOP)" :key="a.id" class="mini pp up" :to="linksPath(a.id)">
      <UiLamp :state="z.kind" /><b>{{ a.name }}</b><small>{{ dur(t - z.since) }}</small>
    </NuxtLink>
    <p v-if="!standing.length" class="gl">Никто не стоит.</p>
    <p v-if="standing.length > TOP" class="gl">И ещё {{ standing.length - TOP }}.</p>
  </section>
  <section>
    <h3>{{ live ? 'Последние сообщения' : `Сообщения к ${clockOf(t)}` }}</h3>
    <p v-if="live && quiet >= 5" class="gl">Тихо {{ dur(quiet) }}.</p>
    <NuxtLink v-for="m in last" :key="m.id" class="lm" :to="`/feed/${m.thread}`">
      <small>
        <b>{{ sender(m.from) }}</b> → <span :class="{ youl: m.to.includes('you') }">{{ receivers(m.to) }}</span><i :class="`t-${m.cls}`">{{ m.label }}</i><time :datetime="m.iso">{{ timeOf(m) }}</time>
      </small>
      <span>{{ m.gist }}</span>
    </NuxtLink>
    <p v-if="!last.length" class="gl">Сообщений ещё не было.</p>
  </section>
</template>
