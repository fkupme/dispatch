<script setup lang="ts">
// Список, в котором новое появляется плавно, а сдвинутое съезжает на место.
// Следит за потомками с атрибутом data-flip. При работе с клавиатуры и в режиме без движения не анимирует.
const root = ref<HTMLElement | null>(null)
const EASE = 'cubic-bezier(.23,1,.32,1)'

let before: Map<string, number> | null = null
let keyboard = false
const onKey = () => (keyboard = true)
const onPointer = () => (keyboard = false)
const calm = () => keyboard || matchMedia('(prefers-reduced-motion:reduce)').matches

const items = () => [...(root.value?.querySelectorAll<HTMLElement>('[data-flip]') ?? [])]

onBeforeUpdate(() => {
  before = calm() ? null : new Map(items().map((e) => [e.dataset.flip ?? '', e.getBoundingClientRect().top]))
})

onUpdated(() => {
  const old = before
  before = null
  if (!old) return
  for (const e of items()) {
    const was = old.get(e.dataset.flip ?? '')
    const top = e.getBoundingClientRect().top
    if (was === undefined) {
      e.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: EASE })
    } else if (Math.abs(was - top) > 1) {
      e.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], { duration: 240, easing: EASE })
    }
  }
})

onMounted(() => {
  document.addEventListener('keydown', onKey)
  document.addEventListener('pointerdown', onPointer)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('pointerdown', onPointer)
})
</script>

<template>
  <div ref="root"><slot /></div>
</template>
