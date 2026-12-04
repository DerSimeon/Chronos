<script setup lang="ts">
interface Account {
  username: string
  displayName: string | null
  locale: string | null
  role: string
  hasPassword: boolean
  identities: { provider: string, subject: string, displayName: string | null, lastLoginAt: string | null }[]
  methods: { password: boolean, discord: boolean }
}

const toast = useToast()
const { t } = useI18n()
const route = useRoute()
const { data: account, refresh } = await useFetch<Account>('/api/v1/account')
const discord = computed(() => account.value?.identities.find(i => i.provider === 'discord'))

if (route.query.linked === 'discord') toast.add({ title: t('account.discordLinked'), color: 'success' })
if (route.query.error === 'discord_taken') toast.add({ title: t('account.discordTaken'), color: 'error' })

const pw = reactive({ current: '', password: '' })
async function changePassword() {
  try {
    await $fetch('/api/v1/account/password', { method: 'PUT', body: { current: pw.current || undefined, password: pw.password } })
    toast.add({ title: t('account.passwordSaved'), color: 'success' })
    Object.assign(pw, { current: '', password: '' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('account.passwordFailed'), description: errorMessage(e), color: 'error' })
  }
}

async function unlinkDiscord() {
  try {
    await $fetch('/api/v1/account/identities/discord', { method: 'DELETE' })
    toast.add({ title: t('account.discordUnlinked'), color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('account.unlinkFailed'), description: errorMessage(e), color: 'error' })
  }
}
</script>

<template>
  <UDashboardPanel id="account">
    <template #header>
      <UDashboardNavbar :title="t('account.title')" />
    </template>

    <template #body>
      <div
        v-if="account"
        class="grid max-w-3xl gap-4"
      >
        <DeckPanel :title="t('profile.title')">
          <ProfileForm
            :display-name="account.displayName"
            :locale="account.locale"
            @saved="toast.add({ title: t('profile.saved'), color: 'success' })"
          />
        </DeckPanel>

        <DeckPanel :title="t('account.identity')">
          <dl class="grid grid-cols-[8rem_1fr] gap-y-1.5 text-sm">
            <dt class="label-caps text-muted">
              {{ t('account.username') }}
            </dt>
            <dd class="font-mono text-highlighted">
              {{ account.username }}
            </dd>
            <dt class="label-caps text-muted">
              {{ t('account.role') }}
            </dt>
            <dd class="font-mono">
              {{ roleLabel(t, account.role) }}
            </dd>
            <dt class="label-caps text-muted">
              {{ t('account.sftp') }}
            </dt>
            <dd class="font-mono text-toned">
              {{ account.username }}.&lt;stack-slug&gt; <span class="text-xs text-dimmed">{{ t('account.sftpHint') }}</span>
            </dd>
          </dl>
        </DeckPanel>

        <DeckPanel :title="t('account.password')">
          <p
            v-if="!account.methods.password"
            class="mb-3 text-xs text-muted"
          >
            {{ t('account.passwordDisabled') }}
          </p>
          <form
            class="space-y-4"
            @submit.prevent="changePassword"
          >
            <UFormField
              v-if="account.hasPassword"
              :label="t('account.currentPassword')"
            >
              <UInput
                v-model="pw.current"
                type="password"
                autocomplete="current-password"
                class="w-full"
              />
            </UFormField>
            <UFormField
              :label="account.hasPassword ? t('account.newPassword') : t('account.setPassword')"
              :help="t('account.passwordHelp')"
            >
              <UInput
                v-model="pw.password"
                type="password"
                autocomplete="new-password"
                class="w-full"
              />
            </UFormField>
            <UButton
              type="submit"
              :label="t('account.savePassword')"
              :color="pw.password.length < 8 ? 'neutral' : 'primary'"
              :variant="pw.password.length < 8 ? 'outline' : 'solid'"
              :disabled="pw.password.length < 8"
            />
          </form>
        </DeckPanel>

        <DeckPanel title="Discord">
          <div
            v-if="discord"
            class="flex items-center justify-between gap-4"
          >
            <div>
              <p class="font-mono text-highlighted">
                {{ discord.displayName ?? t('account.linked') }}
              </p>
              <p class="font-mono text-xs text-muted">
                {{ t('account.discordMeta', { id: discord.subject, at: formatDate(discord.lastLoginAt) }) }}
              </p>
            </div>
            <UButton
              :label="t('account.unlink')"
              color="neutral"
              variant="outline"
              class="hover:text-error"
              @click="unlinkDiscord"
            />
          </div>
          <div
            v-else-if="account.methods.discord"
            class="flex items-center justify-between gap-4"
          >
            <p class="text-sm text-muted">
              {{ t('account.linkHint') }}
            </p>
            <UButton
              :label="t('account.link')"
              color="neutral"
              variant="outline"
              icon="i-simple-icons-discord"
              to="/auth/discord"
              external
            />
          </div>
          <p
            v-else
            class="text-sm text-muted"
          >
            {{ t('account.discordOff') }}
          </p>
        </DeckPanel>
      </div>
    </template>
  </UDashboardPanel>
</template>
