export default defineNuxtConfig({
  modules: ['@nuxt/eslint', '@nuxt/ui', 'nuxt-auth-utils'],
  devtools: { enabled: true },
  css: ['~/assets/css/main.css'],
  // Flight Deck is designed dark-first; light stays available from the toggle.
  colorMode: { preference: 'dark', fallback: 'dark' },
  compatibilityDate: '2026-06-30',
  nitro: { preset: 'bun' },
  eslint: {
    config: { stylistic: { commaDangle: 'never', braceStyle: '1tbs' } }
  }
})
