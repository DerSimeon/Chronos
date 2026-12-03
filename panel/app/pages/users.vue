<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

interface User { id: string, username: string, role: Role, disabledAt: string | null, createdAt: string }

const toast = useToast()
const { user: me } = useUserSession()
const { data: users, refresh } = await useFetch<User[]>('/api/v1/users', { default: () => [] })

const columns: TableColumn<User>[] = [
  { accessorKey: 'username', header: 'Username' },
  { accessorKey: 'role', header: 'Role' },
  { id: 'status', header: 'Status' },
  { accessorKey: 'createdAt', header: 'Created' },
  { id: 'actions' }
]

async function call(fn: () => Promise<unknown>, success: string) {
  try {
    await fn()
    toast.add({ title: success, color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: 'Failed', description: errorMessage(e), color: 'error' })
    await refresh()
  }
}

const patch = (u: User, body: Record<string, unknown>, msg: string) =>
  call(() => $fetch(`/api/v1/users/${u.id}`, { method: 'PATCH', body }), msg)

const remove = (u: User) =>
  call(() => $fetch(`/api/v1/users/${u.id}`, { method: 'DELETE' }), `Deleted ${u.username}`)

const createOpen = ref(false)
const createForm = reactive({ username: '', password: '', role: 'operator' as Role })
async function create() {
  await call(() => $fetch('/api/v1/users', { method: 'POST', body: createForm }), `Created ${createForm.username}`)
  createOpen.value = false
  Object.assign(createForm, { username: '', password: '', role: 'operator' })
}

const pwUser = ref<User | null>(null)
const newPassword = ref('')
async function setPassword() {
  await patch(pwUser.value!, { password: newPassword.value }, `Password changed for ${pwUser.value!.username}`)
  pwUser.value = null
  newPassword.value = ''
}

const roleItems = [...ROLES]
</script>

<template>
  <UDashboardPanel id="users">
    <template #header>
      <UDashboardNavbar title="Users">
        <template #right>
          <UButton
            icon="i-lucide-plus"
            label="New user"
            @click="createOpen = true"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <UTable
        :data="users"
        :columns="columns"
      >
        <template #role-cell="{ row }">
          <USelect
            :model-value="row.original.role"
            :items="roleItems"
            size="sm"
            class="w-32"
            :disabled="row.original.id === me?.id"
            @update:model-value="(role) => patch(row.original, { role }, `Role updated`)"
          />
        </template>
        <template #status-cell="{ row }">
          <UBadge
            v-if="row.original.disabledAt"
            label="disabled"
            color="error"
            variant="subtle"
          />
          <UBadge
            v-else
            label="active"
            color="success"
            variant="subtle"
          />
        </template>
        <template #createdAt-cell="{ row }">
          {{ formatDate(row.original.createdAt) }}
        </template>
        <template #actions-cell="{ row }">
          <div
            v-if="row.original.id !== me?.id"
            class="flex justify-end gap-1"
          >
            <UButton
              label="Password"
              color="neutral"
              variant="ghost"
              size="sm"
              @click="pwUser = row.original"
            />
            <UButton
              :label="row.original.disabledAt ? 'Enable' : 'Disable'"
              color="neutral"
              variant="ghost"
              size="sm"
              @click="patch(row.original, { disabled: !row.original.disabledAt }, 'Updated')"
            />
            <UButton
              label="Delete"
              color="error"
              variant="ghost"
              size="sm"
              @click="remove(row.original)"
            />
          </div>
        </template>
      </UTable>

      <UModal
        v-model:open="createOpen"
        title="New user"
      >
        <template #body>
          <form
            id="create-user"
            class="space-y-4"
            @submit.prevent="create"
          >
            <UFormField
              label="Username"
              required
            >
              <UInput
                v-model="createForm.username"
                class="w-full"
                autocomplete="off"
              />
            </UFormField>
            <UFormField
              label="Password"
              help="At least 8 characters."
              required
            >
              <UInput
                v-model="createForm.password"
                type="password"
                class="w-full"
                autocomplete="new-password"
              />
            </UFormField>
            <UFormField label="Role">
              <USelect
                v-model="createForm.role"
                :items="roleItems"
                class="w-full"
              />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <UButton
            type="submit"
            form="create-user"
            label="Create"
            :disabled="!createForm.username || createForm.password.length < 8"
          />
        </template>
      </UModal>

      <UModal
        :open="!!pwUser"
        :title="`Set password for ${pwUser?.username}`"
        @update:open="(v) => { if (!v) pwUser = null }"
      >
        <template #body>
          <form
            id="set-password"
            @submit.prevent="setPassword"
          >
            <UFormField
              label="New password"
              help="At least 8 characters."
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
            label="Save"
            :disabled="newPassword.length < 8"
          />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
