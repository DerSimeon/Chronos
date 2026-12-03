<script setup lang="ts">
import type { AuthFormField, FormSubmitEvent } from '@nuxt/ui'
import * as z from 'zod'

definePageMeta({ layout: false })

const schema = z.object({ username: z.string().min(1, 'Required'), password: z.string().min(1, 'Required') })
type Schema = z.output<typeof schema>

const fields: AuthFormField[] = [
  { name: 'username', type: 'text', label: 'Username', autocomplete: 'username', required: true },
  { name: 'password', type: 'password', label: 'Password', autocomplete: 'current-password', required: true }
]

const { fetch: refreshSession } = useUserSession()
const error = ref('')
const loading = ref(false)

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
        :fields="fields"
        :loading="loading"
        title="Chronos"
        description="Sign in to manage your servers and stacks."
        icon="i-lucide-hourglass"
        :submit="{ label: 'Sign in', block: true }"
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
