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
const { t } = useI18n()
const { data: accounts, refresh } = await useFetch<ServiceAccount[]>('/api/v1/service-accounts', { default: () => [] })

const columns = computed<TableColumn<ServiceAccount>[]>(() => [
  { accessorKey: 'name', header: t('common.name') },
  { accessorKey: 'description', header: t('sa.description'), meta: wideOnly },
  { accessorKey: 'activeTokens', header: t('sa.activeTokens'), meta: wideOnly },
  { id: 'status', header: t('common.status') },
  { accessorKey: 'createdBy', header: t('sa.createdBy'), meta: wideOnly },
  { id: 'actions' }
])

const createOpen = ref(false)
const form = reactive({ name: '', description: '' })

async function create() {
  try {
    const sa = await $fetch<ServiceAccount>('/api/v1/service-accounts', { method: 'POST', body: form })
    createOpen.value = false
    Object.assign(form, { name: '', description: '' })
    await navigateTo(`/service-accounts/${sa.id}`)
  } catch (e) {
    toast.add({ title: t('sa.createFailed'), description: errorMessage(e), color: 'error' })
  }
}

async function remove(sa: ServiceAccount) {
  try {
    await $fetch(`/api/v1/service-accounts/${sa.id}`, { method: 'DELETE' })
    toast.add({ title: t('sa.deleted', { name: sa.name }), color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('sa.deleteFailed'), description: errorMessage(e), color: 'error' })
  }
}
</script>

<template>
  <UDashboardPanel id="service-accounts">
    <template #header>
      <UDashboardNavbar :title="t('nav.access')">
        <template #right>
          <UButton
            icon="i-lucide-plus"
            :label="t('sa.new')"
            size="sm"
            @click="createOpen = true"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <AccessTabs />
      <p class="text-xs text-muted">
        {{ t('sa.intro') }}
      </p>
      <UTable
        :data="accounts"
        :columns="columns"
      >
        <template #name-cell="{ row }">
          <ULink
            :to="`/service-accounts/${row.original.id}`"
            class="font-mono text-highlighted hover:text-primary"
          >
            {{ row.original.name }}
          </ULink>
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
        <template #actions-cell="{ row }">
          <div class="flex justify-end gap-1">
            <UButton
              :label="t('sa.tokens')"
              color="neutral"
              variant="ghost"
              size="xs"
              :to="`/service-accounts/${row.original.id}`"
            />
            <UButton
              :label="t('common.delete')"
              color="neutral"
              variant="ghost"
              size="xs"
              class="hover:text-error"
              @click="remove(row.original)"
            />
          </div>
        </template>
      </UTable>

      <UModal
        v-model:open="createOpen"
        :title="t('sa.new')"
      >
        <template #body>
          <form
            id="create-sa"
            class="space-y-4"
            @submit.prevent="create"
          >
            <UFormField
              :label="t('common.name')"
              required
            >
              <UInput
                v-model="form.name"
                class="w-full"
                placeholder="github-actions"
              />
            </UFormField>
            <UFormField :label="t('sa.description')">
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
            :label="t('common.create')"
            :disabled="!form.name"
          />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
