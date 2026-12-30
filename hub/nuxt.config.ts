// Хаб агентов: одно приложение, сервер шины и дашборд владельца.
export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  devtools: { enabled: false },
  // Дашборд — рабочий инструмент за ключом владельца, серверный рендер ему не нужен.
  ssr: false,
  typescript: { strict: true },
  // Рядом с компонентами лежат их помощники на TypeScript с именем на дефис (`-useDecide.ts`).
  // По умолчанию Nuxt не следит за файлами на дефис, и в разработке их правки не доходили до браузера.
  // Поэтому «игнорируемую» приставку меняем на ту, которой в проекте нет, а компонентами считаем только `.vue`.
  ignorePrefix: '~ignored-',
  components: [{ path: '~/components', extensions: ['vue'] }],
  css: ['~/assets/css/dashboard.css'],
  app: {
    head: {
      htmlAttrs: { lang: 'ru' },
      title: 'Диспетчерская',
      meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }],
    },
  },
})
