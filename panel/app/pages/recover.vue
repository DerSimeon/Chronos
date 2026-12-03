<script setup lang="ts">
definePageMeta({ layout: false })

const route = useRoute()
const { t } = useI18n()
const code = computed(() => (route.query.code as string) || '')
const error = ref('')
const loading = ref(false)
const { fetch: refreshSession } = useUserSession()

// Redeemed by an explicit click, so link previews/prefetchers can't burn the one-time code.
async function redeem() {
  loading.value = true
  error.value = ''
  try {
    await $fetch('/api/v1/auth/recover', { method: 'POST', body: { code: code.value } })
    await refreshSession()
    await navigateTo('/account')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center p-4">
    <UPageCard
      class="w-full max-w-sm"
      :title="t('recover.title')"
      :description="t('recover.description')"
      icon="i-lucide-life-buoy"
    >
      <UAlert
        v-if="!code"
        color="warning"
        :title="t('recover.noCode')"
        :description="t('recover.howTo')"
      />
      <UAlert
        v-if="error"
        color="error"
        icon="i-lucide-circle-alert"
        :title="error"
      />
      <UButton
        v-if="code"
        :label="t('login.submit')"
        block
        :loading="loading"
        @click="redeem"
      />
    </UPageCard>
  </div>
</template>
