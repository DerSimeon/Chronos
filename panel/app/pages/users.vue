<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

interface User {
  id: string
  username: string
  role: string
  /** Stacks the user may see; [] = all. */
  resourceIds: string[]
  disabledAt: string | null
  createdAt: string
  hasPassword: boolean
  identities: { provider: string, subject: string, displayName: string | null }[]
}

const discordOf = (u: User) => u.identities.find(i => i.provider === 'discord')

const toast = useToast()
const { t } = useI18n()
const { user: me } = useUserSession()
const { data: users, refresh } = await useFetch<User[]>('/api/v1/users', { default: () => [] })
const { data: roles } = await useFetch<RoleDto[]>('/api/v1/roles', { default: () => [] })
const { rows: fleet } = useFleet()
const stackItems = computed(() => fleet.value.map(r => ({ label: r.stack.name, value: r.stack.id })))
const stackName = (id: string) => fleet.value.find(r => r.stack.id === id)?.stack.name

const columns = computed<TableColumn<User>[]>(() => [
  { accessorKey: 'username', header: t('users.username') },
  { accessorKey: 'role', header: t('users.role') },
  { id: 'stacks', header: t('users.stacks'), meta: wideOnly },
  { id: 'login', header: t('users.login'), meta: wideOnly },
  { id: 'status', header: t('common.status') },
  { accessorKey: 'createdAt', header: t('common.created'), meta: wideOnly },
  { id: 'actions' }
])

async function call(fn: () => Promise<unknown>, success: string) {
  try {
    await fn()
    toast.add({ title: success, color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('users.failed'), description: errorMessage(e), color: 'error' })
    await refresh()
  }
}

const patch = (u: User, body: Record<string, unknown>, msg: string) =>
  call(() => $fetch(`/api/v1/users/${u.id}`, { method: 'PATCH', body }), msg)

const remove = (u: User) =>
  call(() => $fetch(`/api/v1/users/${u.id}`, { method: 'DELETE' }), t('users.deleted', { name: u.username }))

const createOpen = ref(false)
const createForm = reactive({ username: '', password: '', discordId: '', role: 'operator', resourceIds: [] as string[] })
async function create() {
  const body = { username: createForm.username, role: createForm.role, resourceIds: createForm.resourceIds, password: createForm.password || undefined, discordId: createForm.discordId || undefined }
  await call(() => $fetch('/api/v1/users', { method: 'POST', body }), t('users.created', { name: createForm.username }))
  createOpen.value = false
  Object.assign(createForm, { username: '', password: '', discordId: '', role: 'operator', resourceIds: [] })
}

const pwUser = ref<User | null>(null)
const newPassword = ref('')
async function setPassword() {
  await patch(pwUser.value!, { password: newPassword.value }, t('users.passwordChanged', { name: pwUser.value!.username }))
  pwUser.value = null
  newPassword.value = ''
}

const discordUser = ref<User | null>(null)
const discordId = ref('')
function editDiscord(u: User) {
  discordUser.value = u
  discordId.value = discordOf(u)?.subject ?? ''
}
async function saveDiscord() {
  await patch(discordUser.value!, { discordId: discordId.value || null }, t('users.discordUpdated', { name: discordUser.value!.username }))
  discordUser.value = null
}

const roleItems = computed(() => roles.value.map(r => ({ label: roleLabel(t, r.name), value: r.name })))

const stacksUser = ref<User | null>(null)
const stacksPick = ref<string[]>([])
function editStacks(u: User) {
  stacksUser.value = u
  stacksPick.value = [...u.resourceIds]
}
async function saveStacks() {
  await patch(stacksUser.value!, { resourceIds: stacksPick.value }, t('users.stacksUpdated', { name: stacksUser.value!.username }))
  stacksUser.value = null
}
const rowActions = (u: User) => [[
  { label: t('users.setPassword'), icon: 'i-lucide-key', onSelect: () => (pwUser.value = u) },
  { label: t('users.discordLink'), icon: 'i-simple-icons-discord', onSelect: () => editDiscord(u) },
  { label: t('users.stacksMenu'), icon: 'i-lucide-layers', onSelect: () => editStacks(u) },
  { label: u.disabledAt ? t('users.enable') : t('users.disable'), icon: u.disabledAt ? 'i-lucide-circle-play' : 'i-lucide-circle-pause', onSelect: () => patch(u, { disabled: !u.disabledAt }, t('users.updated')) }
], [
  { label: t('users.delete'), icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => remove(u) }
]]
</script>

<template>
  <UDashboardPanel id="users">
    <template #header>
      <UDashboardNavbar :title="t('nav.access')">
        <template #right>
          <UButton
            icon="i-lucide-plus"
            :label="t('users.new')"
            size="sm"
            @click="createOpen = true"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <AccessTabs />
      <UTable
        :data="users"
        :columns="columns"
      >
        <template #username-cell="{ row }">
          <span class="font-mono text-highlighted">{{ row.original.username }}</span>
          <span
            v-if="row.original.id === me?.id"
            class="ms-2 label-caps text-dimmed"
          >{{ t('users.you') }}</span>
        </template>
        <template #role-cell="{ row }">
          <USelect
            :model-value="row.original.role"
            :items="roleItems"
            size="xs"
            class="w-28"
            :disabled="row.original.id === me?.id"
            @update:model-value="(role) => patch(row.original, { role }, t('users.roleUpdated'))"
          />
        </template>
        <template #stacks-cell="{ row }">
          <span
            v-if="!row.original.resourceIds.length"
            class="text-xs text-muted"
          >{{ t('users.allStacks') }}</span>
          <span
            v-else
            class="font-mono text-xs text-toned"
            :title="row.original.resourceIds.map(id => stackName(id) ?? id).join(', ')"
          >{{ t('users.someStacks', { n: row.original.resourceIds.length }) }}</span>
        </template>
        <template #login-cell="{ row }">
          <div class="flex gap-1 font-mono text-[11px]">
            <span
              v-if="row.original.hasPassword"
              class="border border-default px-1 text-toned"
            >{{ t('users.password') }}</span>
            <span
              v-if="discordOf(row.original)"
              class="border border-default px-1 text-toned"
            >discord:{{ discordOf(row.original)!.displayName ?? discordOf(row.original)!.subject }}</span>
          </div>
        </template>
        <template #status-cell="{ row }">
          <span class="flex items-center gap-2">
            <span
              class="size-2 rounded-full"
              :class="row.original.disabledAt ? 'bg-(--ui-text-dimmed)' : 'bg-success'"
            />
            <span class="label-caps text-muted">{{ row.original.disabledAt ? t('common.disabled') : t('users.active') }}</span>
          </span>
        </template>
        <template #createdAt-cell="{ row }">
          <span class="font-mono text-xs text-muted">{{ formatDate(row.original.createdAt) }}</span>
        </template>
        <template #actions-cell="{ row }">
          <div
            v-if="row.original.id !== me?.id"
            class="flex justify-end"
          >
            <UDropdownMenu
              :items="rowActions(row.original)"
              :content="{ align: 'end' }"
            >
              <UButton
                icon="i-lucide-ellipsis"
                color="neutral"
                variant="ghost"
                size="xs"
                :aria-label="t('users.actionsFor', { name: row.original.username })"
              />
            </UDropdownMenu>
          </div>
        </template>
      </UTable>

      <InviteManager
        :role-items="roleItems"
        :stack-items="stackItems"
      />

      <UModal
        v-model:open="createOpen"
        :title="t('users.new')"
      >
        <template #body>
          <form
            id="create-user"
            class="space-y-4"
            @submit.prevent="create"
          >
            <UFormField
              :label="t('users.username')"
              required
            >
              <UInput
                v-model="createForm.username"
                class="w-full"
                autocomplete="off"
              />
            </UFormField>
            <UFormField
              :label="t('login.password')"
              :help="t('users.passwordHelp')"
            >
              <UInput
                v-model="createForm.password"
                type="password"
                class="w-full"
                autocomplete="new-password"
              />
            </UFormField>
            <UFormField
              :label="t('users.discordId')"
              :help="t('users.discordIdHelp')"
            >
              <UInput
                v-model="createForm.discordId"
                class="w-full"
                inputmode="numeric"
              />
            </UFormField>
            <UFormField :label="t('users.role')">
              <USelect
                v-model="createForm.role"
                :items="roleItems"
                class="w-full"
              />
            </UFormField>
            <UFormField
              :label="t('users.stacks')"
              :help="t('users.stacksHelp')"
            >
              <USelectMenu
                v-model="createForm.resourceIds"
                :items="stackItems"
                value-key="value"
                multiple
                :placeholder="t('users.allStacks')"
                class="w-full"
              />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <UButton
            type="submit"
            form="create-user"
            :label="t('common.create')"
            :disabled="!createForm.username || (createForm.password.length < 8 && !createForm.discordId)"
          />
        </template>
      </UModal>

      <UModal
        :open="!!stacksUser"
        :title="t('users.stacksFor', { name: stacksUser?.username })"
        @update:open="(v) => { if (!v) stacksUser = null }"
      >
        <template #body>
          <form
            id="set-stacks"
            @submit.prevent="saveStacks"
          >
            <UFormField
              :label="t('users.stacks')"
              :help="t('users.stacksHelp')"
            >
              <USelectMenu
                v-model="stacksPick"
                :items="stackItems"
                value-key="value"
                multiple
                :placeholder="t('users.allStacks')"
                class="w-full"
              />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <UButton
            type="submit"
            form="set-stacks"
            :label="t('common.save')"
          />
        </template>
      </UModal>

      <UModal
        :open="!!discordUser"
        :title="t('users.discordFor', { name: discordUser?.username })"
        @update:open="(v) => { if (!v) discordUser = null }"
      >
        <template #body>
          <form
            id="set-discord"
            @submit.prevent="saveDiscord"
          >
            <UFormField
              :label="t('users.discordId')"
              :help="t('users.unlinkHelp')"
            >
              <UInput
                v-model="discordId"
                class="w-full"
                inputmode="numeric"
              />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <UButton
            type="submit"
            form="set-discord"
            :label="t('common.save')"
          />
        </template>
      </UModal>

      <UModal
        :open="!!pwUser"
        :title="t('users.passwordFor', { name: pwUser?.username })"
        @update:open="(v) => { if (!v) pwUser = null }"
      >
        <template #body>
          <form
            id="set-password"
            @submit.prevent="setPassword"
          >
            <UFormField
              :label="t('account.newPassword')"
              :help="t('account.passwordHelp')"
            >
              <UInput
                v-model="newPassword"
                type="password"
                class="w-full"
                autocomplete="new-password"
              />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <UButton
            type="submit"
            form="set-password"
            :label="t('common.save')"
            :disabled="newPassword.length < 8"
          />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
