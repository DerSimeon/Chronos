<script setup lang="ts">
interface Account {
  username: string
  role: Role
  hasPassword: boolean
  identities: { provider: string, subject: string, displayName: string | null, lastLoginAt: string | null }[]
  methods: { password: boolean, discord: boolean }
}

const toast = useToast()
const route = useRoute()
const { data: account, refresh } = await useFetch<Account>('/api/v1/account')
const discord = computed(() => account.value?.identities.find(i => i.provider === 'discord'))

if (route.query.linked === 'discord') toast.add({ title: 'Discord linked', color: 'success' })
if (route.query.error === 'discord_taken') toast.add({ title: 'That Discord account is linked to another user', color: 'error' })

const pw = reactive({ current: '', password: '' })
async function changePassword() {
  try {
    await $fetch('/api/v1/account/password', { method: 'PUT', body: { current: pw.current || undefined, password: pw.password } })
    toast.add({ title: 'Password saved', color: 'success' })
    Object.assign(pw, { current: '', password: '' })
    await refresh()
  } catch (e) {
    toast.add({ title: 'Could not change password', description: errorMessage(e), color: 'error' })
  }
}

async function unlinkDiscord() {
  try {
    await $fetch('/api/v1/account/identities/discord', { method: 'DELETE' })
    toast.add({ title: 'Discord unlinked', color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: 'Could not unlink', description: errorMessage(e), color: 'error' })
  }
}
</script>

<template>
  <UDashboardPanel id="account">
    <template #header>
      <UDashboardNavbar title="Account" />
    </template>

    <template #body>
      <div
        v-if="account"
        class="grid max-w-3xl gap-4"
      >
        <DeckPanel title="Identity">
          <dl class="grid grid-cols-[8rem_1fr] gap-y-1.5 text-sm">
            <dt class="label-caps text-muted">
              Username
            </dt>
            <dd class="font-mono text-highlighted">
              {{ account.username }}
            </dd>
            <dt class="label-caps text-muted">
              Role
            </dt>
            <dd class="font-mono">
              {{ account.role }}
            </dd>
            <dt class="label-caps text-muted">
              SFTP login
            </dt>
            <dd class="font-mono text-toned">
              {{ account.username }}.&lt;stack-slug&gt; <span class="text-xs text-dimmed">(password or an API token)</span>
            </dd>
          </dl>
        </DeckPanel>

        <DeckPanel title="Password">
          <p
            v-if="!account.methods.password"
            class="mb-3 text-xs text-muted"
          >
            Password login is disabled on this panel. A password still helps if the login methods change, and it works for SFTP.
          </p>
          <form
            class="space-y-4"
            @submit.prevent="changePassword"
          >
            <UFormField
              v-if="account.hasPassword"
              label="Current password"
            >
              <UInput
                v-model="pw.current"
                type="password"
                autocomplete="current-password"
                class="w-full"
              />
            </UFormField>
            <UFormField
              :label="account.hasPassword ? 'New password' : 'Set a password'"
              help="At least 8 characters."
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
              label="Save password"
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
                {{ discord.displayName ?? 'Linked' }}
              </p>
              <p class="font-mono text-xs text-muted">
                ID {{ discord.subject }} · last login {{ formatDate(discord.lastLoginAt) }}
              </p>
            </div>
            <UButton
              label="Unlink"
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
              Link your Discord account to sign in with it.
            </p>
            <UButton
              label="Link Discord"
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
            Discord login is not enabled on this panel.
          </p>
        </DeckPanel>
      </div>
    </template>
  </UDashboardPanel>
</template>
