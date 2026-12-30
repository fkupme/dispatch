<script setup lang="ts">
// Выпадающий список из макета: кнопка с подписью и значением, варианты со стрелками и Esc.
const props = defineProps<{ label: string; options: Array<[value: string, label: string]> }>()
const model = defineModel<string>({ required: true })

const open = ref(false)
const root = ref<HTMLElement | null>(null)
const button = ref<HTMLButtonElement | null>(null)
const current = computed(() => props.options.find((o) => o[0] === model.value) ?? props.options[0])

function items(): HTMLButtonElement[] {
  return [...(root.value?.querySelectorAll<HTMLButtonElement>('.selm button') ?? [])]
}

async function show(): Promise<void> {
  open.value = true
  await nextTick()
  const list = items()
  ;(list.find((b) => b.getAttribute('aria-selected') === 'true') ?? list[0])?.focus()
}

function pick(value: string): void {
  model.value = value
  open.value = false
  button.value?.focus()
}

function onListKey(e: KeyboardEvent): void {
  const list = items()
  const i = list.indexOf(e.target as HTMLButtonElement)
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    open.value = false
    button.value?.focus()
  } else if (e.key === 'Tab') {
    open.value = false
  }
}

function onOutside(e: MouseEvent): void {
  if (open.value && !root.value?.contains(e.target as Node)) open.value = false
}

onMounted(() => document.addEventListener('click', onOutside))
onBeforeUnmount(() => document.removeEventListener('click', onOutside))
</script>

<template>
  <div ref="root" class="sel">
    <button
      ref="button"
      type="button"
      class="selb"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-label="`${label}: ${current?.[1]}`"
      @click="open ? (open = false) : show()"
      @keydown.down.prevent="show()"
    >
      <span class="sell">{{ label }}</span><span class="selv">{{ current?.[1] }}</span><UiIc name="dn" />
    </button>
    <div class="selm" role="listbox" :aria-label="label" :hidden="!open" @keydown="onListKey">
      <button
        v-for="o in options"
        :key="o[0]"
        type="button"
        role="option"
        tabindex="-1"
        :aria-selected="o[0] === current?.[0]"
        @click="pick(o[0])"
      >
        {{ o[1] }}<UiIc v-if="o[0] === current?.[0]" name="ok" />
      </button>
    </div>
  </div>
</template>
