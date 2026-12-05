<script setup lang="ts">
definePageMeta({ layout: false })

const { data: methods } = await useFetch('/api/v1/auth/methods')
const route = useRoute()
const { t, locale, locales, setLocale } = useI18n()

const queryErrors: Record<string, string> = { discord_not_linked: 'login.discordNotLinked', discord_failed: 'login.discordFailed', discord_unavailable: 'login.discordUnavailable', invite_invalid: 'invite.invalid' }
const queryError = queryErrors[route.query.error as string]
const error = ref(queryError ? t(queryError) : '')
const loading = ref(false)
const form = reactive({ username: '', password: '' })
const { fetch: refreshSession } = useUserSession()

async function onSubmit() {
  error.value = ''
  loading.value = true
  try {
    await $fetch('/api/v1/auth/login', { method: 'POST', body: form })
    await refreshSession()
    useBoot().play()
    await navigateTo(safeNext(route.query.next))
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}
const enabled = computed(() => Object.entries(methods.value ?? {}).filter(([, on]) => on).map(([m]) => m.toUpperCase()).join(' · '))
</script>

<template>
  <main class="grid min-h-dvh place-items-center p-4">
    <div class="w-full max-w-sm rounded-sm border border-default bg-muted">
      <div class="flex items-center gap-2 border-b border-default px-4 py-3">
        <span class="size-1.5 bg-primary" />
        <span class="font-condensed text-[15px] font-semibold tracking-[0.18em] text-highlighted">CHRONOS</span>
        <span class="ms-auto label-caps text-dimmed">{{ t('login.title') }}</span>
      </div>

      <form
        v-if="methods?.password"
        class="space-y-3 px-4 py-4"
        @submit.prevent="onSubmit"
      >
        <UFormField
          :label="t('login.username')"
          name="username"
        >
          <UInput
            v-model="form.username"
            autocomplete="username"
            required
            autofocus
            class="w-full"
            :ui="{ base: 'font-mono' }"
          />
        </UFormField>
        <UFormField
          :label="t('login.password')"
          name="password"
        >
          <UInput
            v-model="form.password"
            type="password"
            autocomplete="current-password"
            required
            class="w-full"
            :ui="{ base: 'font-mono' }"
          />
        </UFormField>
        <UButton
          type="submit"
          :label="t('login.submit')"
          block
          :loading="loading"
        />
      </form>

      <div
        v-if="methods?.discord"
        class="px-4 pb-4"
        :class="{ 'pt-4': !methods?.password }"
      >
        <UButton
          :label="t('login.discord')"
          icon="i-simple-icons-discord"
          color="neutral"
          variant="outline"
          block
          :to="route.query.next ? `/auth/discord?next=${encodeURIComponent(safeNext(route.query.next))}` : '/auth/discord'"
          external
        />
      </div>

      <div
        v-if="error"
        role="alert"
        class="flex items-start gap-2 border-t border-error bg-error/12 px-4 py-2 text-sm text-error"
      >
        <span class="mt-1.5 size-1.5 shrink-0 rounded-full bg-error" />{{ error }}
      </div>

      <div class="flex items-center gap-2 border-t border-default px-4 py-1.5">
        <span class="label-caps text-dimmed">{{ t('login.methods') }}</span>
        <span class="font-mono text-[11px] text-muted">{{ enabled || '—' }}</span>
        <span class="ms-auto flex gap-1">
          <button
            v-for="l in locales"
            :key="l.code"
            type="button"
            class="label-caps px-1 hover:text-highlighted"
            :class="l.code === locale ? 'text-primary' : 'text-dimmed'"
            :aria-pressed="l.code === locale"
            @click="setLocale(l.code)"
          >
            {{ l.code }}
          </button>
        </span>
      </div>
    </div>
  </main>
</template>
