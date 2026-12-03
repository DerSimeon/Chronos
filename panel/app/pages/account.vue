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
        <UCard>
          <template #header>
            <span class="font-medium">Password</span>
          </template>
          <UAlert
            v-if="!account.methods.password"
            class="mb-4"
            color="neutral"
            variant="subtle"
            icon="i-lucide-info"
            title="Password login is currently disabled on this panel."
            description="A password still helps if the login methods change later."
          />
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
              :disabled="pw.password.length < 8"
            />
          </form>
        </UCard>

        <UCard>
          <template #header>
            <span class="font-medium">Discord</span>
          </template>
          <div
            v-if="discord"
            class="flex items-center justify-between gap-4"
          >
            <div>
              <p class="font-medium">
                {{ discord.displayName ?? 'Linked' }}
              </p>
              <p class="text-sm text-muted">
                ID {{ discord.subject }} · last login {{ formatDate(discord.lastLoginAt) }}
              </p>
            </div>
            <UButton
              label="Unlink"
              color="error"
              variant="outline"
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
        </UCard>
      </div>
    </template>
  </UDashboardPanel>
</template>
