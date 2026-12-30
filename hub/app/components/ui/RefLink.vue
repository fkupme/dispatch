<script setup lang="ts">
// Ссылка на задачу или решение по ключу. Куда ведёт, определяем по данным доски.
// Систему передаём в адресе: ключи разных систем могут совпасть.
const props = defineProps<{ system: string; id: string }>()
const { decision } = useBoard()

const to = computed(() => ({
  path: `/${decision(props.system, props.id) ? 'decide' : 'tasks'}/${encodeURIComponent(props.id)}`,
  query: { s: props.system },
}))
</script>

<template>
  <NuxtLink class="ref" :to="to">{{ id }}</NuxtLink>
</template>
