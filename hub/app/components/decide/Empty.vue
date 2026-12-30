<script setup lang="ts">
import { pl } from '~/utils/format'

// Карточка пустой очереди. Агентов ещё нет — говорим, как начать. Агенты есть — владельца никто не ждёт.
const { board, inSys } = useBoard()

const agents = computed(() => (board.value?.agents ?? []).filter(inSys))
const working = computed(() => agents.value.filter((a) => a.kind !== 'sub' && a.state === 'work').length)
</script>

<template>
  <div v-if="!agents.length" class="dc none">
    <h1 tabindex="-1">Команды ещё нет</h1>
    <p class="ctx">Запустите оркестратора в папке проекта. Он назовёт себя, соберёт команду, и вопросы к вам появятся здесь.</p>
  </div>
  <div v-else class="dc none">
    <h1 tabindex="-1">Вас никто не ждёт</h1>
    <p class="ctx">
      {{ working ? `${working} ${pl(working, 'агент работает', 'агента работают', 'агентов работают')} без вас.` : 'Работы сейчас нет.' }}
      Когда понадобится ваш выбор, вопрос появится здесь.
    </p>
    <p class="act">
      <NuxtLink class="bt big" to="/queues">Посмотреть, кто кого ждёт</NuxtLink>
      <NuxtLink class="bt big gh" to="/feed">Почитать споры</NuxtLink>
    </p>
  </div>
</template>
