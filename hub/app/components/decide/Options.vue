<script setup lang="ts">
import type { BoardDecision } from '#shared/board'
import { listNames, useDecide } from './-useDecide'

// Варианты решения: последствия слева, совет команды, цена, обратимость и кто возражал — справа.
// Сначала плюсы, потом минусы. Это обычные переключатели, поэтому стрелки между вариантами работают сами.
const props = defineProps<{ decision: BoardDecision }>()
const { name } = useBoard()
const { choice, pick, applied } = useDecide()

const chosen = computed(() => choice(props.decision))
const current = computed(() => (props.decision.kind === 'temp' ? applied(props.decision) : null))
</script>

<template>
  <div class="opts" role="radiogroup" aria-label="Варианты">
    <label v-for="o in decision.options" :key="o.id" class="opt" :class="{ on: chosen === o.id }">
      <input type="radio" name="o" :value="o.id" :checked="chosen === o.id" :data-k="`o-${o.id}`" @change="pick(decision, o.id)" />
      <span class="okk">{{ o.id }}</span>
      <span class="ob">
        <b>{{ o.title }}</b>
        <span class="cs">
          <span v-for="c in o.pros" :key="`p${c}`" class="cp">{{ c }}</span>
          <span v-for="c in o.cons" :key="`m${c}`" class="cm">{{ c }}</span>
        </span>
      </span>
      <span class="om">
        <em v-if="decision.recommendation === o.id">Советует команда</em>
        <em v-if="current === o.id" class="cur">Так сейчас</em>
        <span v-if="o.cost">{{ o.cost }}</span>
        <span v-if="o.undo">{{ o.undo }}</span>
        <span v-if="o.against.length" class="ag"><UiIc name="no" />против {{ listNames(o.against.map(name)) }}</span>
      </span>
    </label>
  </div>
</template>
