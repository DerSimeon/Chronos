<script setup lang="ts">
import { de, en } from '@nuxt/ui/locale'

const { locale } = useI18n()
// Nuxt UI's own strings (table empty state, close buttons, ...) follow the same language.
const uiLocale = computed(() => (locale.value === 'de' ? de : en))
useHead({ htmlAttrs: { lang: locale } })
const boot = useBoot()
</script>

<template>
  <UApp :locale="uiLocale">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <BootScreen
      v-if="boot.active.value"
      @done="boot.done"
    />
  </UApp>
</template>
