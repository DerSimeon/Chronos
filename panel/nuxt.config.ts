export default defineNuxtConfig({
  modules: ['@nuxt/eslint', '@nuxt/ui', 'nuxt-auth-utils'],
  devtools: { enabled: true },
  app: { head: { htmlAttrs: { class: 'dark' } } },
  css: ['~/assets/css/main.css'],
  // Flight Deck is dark only: no color-mode module, `dark` pinned on <html> so dark: variants apply.
  ui: { colorMode: false },
  compatibilityDate: '2026-06-30',
  nitro: { preset: 'bun' },
  eslint: {
    config: { stylistic: { commaDangle: 'never', braceStyle: '1tbs' } }
  }
})
