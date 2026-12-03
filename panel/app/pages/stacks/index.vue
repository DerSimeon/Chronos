<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

const { data: stacks } = await useFetch<Stack[]>('/api/v1/stacks', { default: () => [] })
const columns: TableColumn<Stack>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'slug', header: 'Project' },
  { accessorKey: 'updatedAt', header: 'Updated' }
]
</script>

<template>
  <UDashboardPanel id="stacks">
    <template #header>
      <UDashboardNavbar title="Stacks">
        <template #right>
          <UButton
            icon="i-lucide-plus"
            label="New stack"
            to="/stacks/new"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <UTable
        :data="stacks"
        :columns="columns"
      >
        <template #name-cell="{ row }">
          <ULink
            :to="`/stacks/${row.original.id}`"
            class="font-medium"
          >
            {{ row.original.name }}
          </ULink>
          <UBadge
            v-if="row.original.unsafe"
            label="unsafe"
            color="warning"
            variant="subtle"
            size="sm"
            class="ms-2"
          />
        </template>
        <template #slug-cell="{ row }">
          <code class="text-xs">chr-{{ row.original.slug }}</code>
        </template>
        <template #updatedAt-cell="{ row }">
          {{ formatDate(row.original.updatedAt) }}
        </template>
        <template #empty>
          <div class="py-8 text-center text-muted">
            No stacks yet. Create one from a compose file.
          </div>
        </template>
      </UTable>
    </template>
  </UDashboardPanel>
</template>
