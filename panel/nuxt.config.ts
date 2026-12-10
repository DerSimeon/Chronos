export default defineNuxtConfig({
  modules: ['@nuxt/eslint', '@nuxt/ui', 'nuxt-auth-utils', '@nuxtjs/i18n'],
  devtools: { enabled: true },
  app: {
    head: {
      htmlAttrs: { class: 'dark' },
      link: [
        { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
        { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' }
      ]
    }
  },
  css: ['~/assets/css/main.css'],
  // Flight Deck is dark only: no color-mode module, `dark` pinned on <html> so dark: variants apply.
  ui: { colorMode: false },
  compatibilityDate: '2026-06-30',
  // node-server, run by Bun: the bun preset buffers every request body in memory and drops the client IP.
  nitro: { preset: 'node-server' },
  // Build logs in .rolldown for the Rolldown tab of Nuxt DevTools.
  vite: { build: { rolldownOptions: { devtools: {} } } },
  eslint: {
    config: { stylistic: { commaDangle: 'never', braceStyle: '1tbs' } }
  },
  // UI language comes from the user's profile (plugins/locale.ts), not the URL; before sign-in, browser language + cookie.
  i18n: {
    locales: [{ code: 'en', name: 'English', file: 'en.json' }, { code: 'de', name: 'Deutsch', file: 'de.json' }],
    defaultLocale: 'en',
    strategy: 'no_prefix',
    detectBrowserLanguage: { useCookie: true, cookieKey: 'chronos_locale', fallbackLocale: 'en' }
  }
})
