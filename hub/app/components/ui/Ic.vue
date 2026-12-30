<script setup lang="ts">
import { ICONS, type IconName } from '~/utils/icons'

defineProps<{ name: IconName }>()
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html: содержимое значков статично и лежит в коде -->
  <svg class="ic" viewBox="0 0 16 16" aria-hidden="true" v-html="ICONS[name]" />
</template>
