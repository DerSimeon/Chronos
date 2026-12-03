/** Keeps the UI language on the signed-in user's choice (stored on the user, carried in the session). */
export default defineNuxtPlugin({
  name: 'chronos-locale',
  dependsOn: ['i18n:plugin'],
  setup(nuxtApp) {
    const { user } = useUserSession()
    watch(() => user.value?.locale, (l) => {
      if (l && l !== nuxtApp.$i18n.locale.value) void nuxtApp.$i18n.setLocale(l)
    }, { immediate: true })
  }
})
