<script setup lang="ts">
// Название системы рядом с объектом. Показывается, только когда выбраны «Все системы».
// Берём короткое название из устава, если оно есть.
defineProps<{ system: string }>()
const { sys, systemName, systemShort } = useBoard()
</script>

<template>
  <span v-if="sys === 'all'" class="sysn" :title="systemName(system)">{{ systemShort(system) }}</span>
</template>
