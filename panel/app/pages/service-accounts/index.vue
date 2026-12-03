<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

interface ServiceAccount {
  id: string
  name: string
  description: string
  disabledAt: string | null
  activeTokens: number
  createdBy: string | null
  createdAt: string
}

const toast = useToast()
const { data: accounts, refresh } = await useFetch<ServiceAccount[]>('/api/v1/service-accounts', { default: () => [] })

const columns: TableColumn<ServiceAccount>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'description', header: 'Description' },
  { accessorKey: 'activeTokens', header: 'Active tokens' },
  { id: 'status', header: 'Status' },
  { accessorKey: 'createdBy', header: 'Created by' },
  { id: 'actions' }
]

const createOpen = ref(false)
const form = reactive({ name: '', description: '' })

async function create() {
  try {
    const sa = await $fetch<ServiceAccount>('/api/v1/service-accounts', { method: 'POST', body: form })
    createOpen.value = false
    Object.assign(form, { name: '', description: '' })
    await navigateTo(`/service-accounts/${sa.id}`)
  } catch (e) {
    toast.add({ title: 'Could not create service account', description: errorMessage(e), color: 'error' })
  }
}

async function remove(sa: ServiceAccount) {
  try {
    await $fetch(`/api/v1/service-accounts/${sa.id}`, { method: 'DELETE' })
    toast.add({ title: `Deleted ${sa.name}`, color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: 'Could not delete', description: errorMessage(e), color: 'error' })
  }
}
</script>

<template>
  <UDashboardPanel id="service-accounts">
    <template #header>
      <UDashboardNavbar title="Service accounts">
        <template #right>
          <UButton
            icon="i-lucide-plus"
            label="New service account"
            @click="createOpen = true"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <p class="text-sm text-muted">
        Non-login identities for CI/CD and agents. They authenticate only with API tokens.
      </p>
      <UTable
        :data="accounts"
        :columns="columns"
      >
        <template #name-cell="{ row }">
          <ULink
            :to="`/service-accounts/${row.original.id}`"
            class="font-medium"
          >
            {{ row.original.name }}
          </ULink>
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
        <template #actions-cell="{ row }">
          <div class="flex justify-end gap-1">
            <UButton
              label="Tokens"
              color="neutral"
              variant="ghost"
              size="sm"
              :to="`/service-accounts/${row.original.id}`"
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
        title="New service account"
      >
        <template #body>
          <form
            id="create-sa"
            class="space-y-4"
            @submit.prevent="create"
          >
            <UFormField
              label="Name"
              required
            >
              <UInput
                v-model="form.name"
                class="w-full"
                placeholder="github-actions"
              />
            </UFormField>
            <UFormField label="Description">
              <UTextarea
                v-model="form.description"
                class="w-full"
              />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <UButton
            type="submit"
            form="create-sa"
            label="Create"
            :disabled="!form.name"
          />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
