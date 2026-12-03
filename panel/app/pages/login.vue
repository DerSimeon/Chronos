<script setup lang="ts">
import type { AuthFormField, FormSubmitEvent } from '@nuxt/ui'
import * as z from 'zod'

definePageMeta({ layout: false })

const { data: methods } = await useFetch('/api/v1/auth/methods')
const route = useRoute()

const schema = z.object({ username: z.string().min(1, 'Required'), password: z.string().min(1, 'Required') })
type Schema = z.output<typeof schema>

const fields: AuthFormField[] = [
  { name: 'username', type: 'text', label: 'Username', autocomplete: 'username', required: true },
  { name: 'password', type: 'password', label: 'Password', autocomplete: 'current-password', required: true }
]

const queryErrors: Record<string, string> = {
  discord_not_linked: 'This Discord account is not linked to a Chronos user. Ask an admin to link it.',
  discord_failed: 'Discord login failed. Try again, or use password login if enabled.'
}
const error = ref(queryErrors[route.query.error as string] ?? '')
const loading = ref(false)
const { fetch: refreshSession } = useUserSession()

const providers = computed(() => methods.value?.discord
  ? [{ label: 'Continue with Discord', icon: 'i-simple-icons-discord', color: 'neutral' as const, variant: 'subtle' as const, to: '/auth/discord', external: true }]
  : [])

async function onSubmit(event: FormSubmitEvent<Schema>) {
  error.value = ''
  loading.value = true
  try {
    await $fetch('/api/v1/auth/login', { method: 'POST', body: event.data })
    await refreshSession()
    await navigateTo('/')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center p-4">
    <UPageCard class="w-full max-w-sm">
      <UAuthForm
        :schema="schema"
        :fields="methods?.password ? fields : []"
        :providers="providers"
        :loading="loading"
        :separator="methods?.password && methods?.discord ? 'or' : ''"
        title="Chronos"
        description="Sign in to manage your servers and stacks."
        icon="i-lucide-hourglass"
        :submit="methods?.password ? { label: 'Sign in', block: true } : undefined"
        @submit="onSubmit"
      >
        <template
          v-if="error"
          #validation
        >
          <UAlert
            color="error"
            icon="i-lucide-circle-alert"
            :title="error"
          />
        </template>
      </UAuthForm>
    </UPageCard>
  </div>
</template>
