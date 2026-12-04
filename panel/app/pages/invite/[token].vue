<script setup lang="ts">
/** Public: accept an invite link with a new username + password, or with Discord. */
definePageMeta({ layout: false })

const route = useRoute()
const token = route.params.token as string
const { t } = useI18n()
const { data: invite, error: loadError } = await useFetch<{ role: string, expiresAt: string, methods: { password: boolean, discord: boolean } }>(
  '/api/v1/auth/invite', { query: { token } }
)
const { fetch: refreshSession, clear, loggedIn, user } = useUserSession()
// Signed in: the Discord button would link Discord to that account instead of using the invite.
async function signOut() {
  await $fetch('/api/v1/auth/logout', { method: 'POST' })
  await clear()
}

const form = reactive({ username: '', password: '', confirm: '' })
const error = ref('')
const loading = ref(false)
async function onSubmit() {
  error.value = ''
  if (form.password !== form.confirm) {
    error.value = t('invite.mismatch')
    return
  }
  loading.value = true
  try {
    await $fetch('/api/v1/auth/invite', { method: 'POST', body: { token, username: form.username, password: form.password } })
    await refreshSession()
    useBoot().play()
    await navigateTo('/')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <main class="grid min-h-dvh place-items-center p-4">
    <div class="w-full max-w-sm rounded-sm border border-default bg-muted">
      <div class="flex items-center gap-2 border-b border-default px-4 py-3">
        <span class="size-1.5 bg-primary" />
        <span class="font-condensed text-[15px] font-semibold tracking-[0.18em] text-highlighted">CHRONOS</span>
        <span class="ms-auto label-caps text-dimmed">{{ t('invite.title') }}</span>
      </div>

      <div
        v-if="loadError || !invite"
        role="alert"
        class="space-y-3 px-4 py-4 text-sm"
      >
        <p class="text-error">
          {{ t('invite.invalid') }}
        </p>
        <UButton
          to="/login"
          :label="t('invite.toLogin')"
          color="neutral"
          variant="outline"
          block
        />
      </div>

      <div
        v-else-if="loggedIn"
        class="space-y-3 px-4 py-4 text-sm"
      >
        <p class="text-toned">
          {{ t('invite.signedIn', { name: user?.username }) }}
        </p>
        <UButton
          :label="t('invite.signOut')"
          color="neutral"
          variant="outline"
          block
          @click="signOut"
        />
      </div>

      <template v-else>
        <p class="px-4 pt-4 text-sm text-toned">
          {{ t('invite.intro', { role: roleLabel(t, invite.role) }) }}
          <span class="block text-xs text-muted">{{ t('invite.expires', { at: formatDate(invite.expiresAt) }) }}</span>
        </p>
        <form
          v-if="invite.methods.password"
          class="space-y-3 px-4 py-4"
          @submit.prevent="onSubmit"
        >
          <UFormField
            :label="t('login.username')"
            :help="t('invite.usernameHelp')"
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
            :help="t('invite.passwordHelp')"
            name="password"
          >
            <UInput
              v-model="form.password"
              type="password"
              autocomplete="new-password"
              required
              minlength="8"
              class="w-full"
              :ui="{ base: 'font-mono' }"
            />
          </UFormField>
          <UFormField
            :label="t('invite.confirm')"
            name="confirm"
          >
            <UInput
              v-model="form.confirm"
              type="password"
              autocomplete="new-password"
              required
              class="w-full"
              :ui="{ base: 'font-mono' }"
            />
          </UFormField>
          <UButton
            type="submit"
            :label="t('invite.submit')"
            block
            :loading="loading"
          />
        </form>
        <div
          v-if="invite.methods.discord"
          class="px-4 pb-4"
          :class="{ 'pt-4': !invite.methods.password }"
        >
          <UButton
            :label="t('invite.discord')"
            icon="i-simple-icons-discord"
            color="neutral"
            variant="outline"
            block
            :to="`/auth/discord?invite=${encodeURIComponent(token)}`"
            external
          />
        </div>
      </template>

      <div
        v-if="error"
        role="alert"
        class="flex items-start gap-2 border-t border-error bg-error/12 px-4 py-2 text-sm text-error"
      >
        <span class="mt-1.5 size-1.5 shrink-0 rounded-full bg-error" />{{ error }}
      </div>
    </div>
  </main>
</template>
