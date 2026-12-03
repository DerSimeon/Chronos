<script setup lang="ts">
definePageMeta({ layout: false })

const route = useRoute()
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
      title="Recovery login"
      description="Sign in with a one-time code from the server's recover command."
      icon="i-lucide-life-buoy"
    >
      <UAlert
        v-if="!code"
        color="warning"
        title="No code in the link"
        description="Run: docker compose exec chronos bun scripts/recover.ts <username>"
      />
      <UAlert
        v-if="error"
        color="error"
        icon="i-lucide-circle-alert"
        :title="error"
      />
      <UButton
        v-if="code"
        label="Sign in"
        block
        :loading="loading"
        @click="redeem"
      />
    </UPageCard>
  </div>
</template>
