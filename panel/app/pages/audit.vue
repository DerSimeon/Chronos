<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

interface AuditRow {
  id: string
  at: string
  actorType: string
  actorName: string | null
  action: string
  resourceType: string | null
  resourceId: string | null
  result: 'ok' | 'denied' | 'error'
  ip: string | null
  detail: unknown
}

const filters = reactive({ actor: '', action: '', result: undefined as AuditRow['result'] | undefined })
const rows = ref<AuditRow[]>([])
const done = ref(false)
const loading = ref(false)
// Forwards the session cookie during SSR; plain $fetch would not.
const requestFetch = useRequestFetch()

async function load(reset = false) {
  loading.value = true
  try {
    const page = await requestFetch<AuditRow[]>('/api/v1/audit', {
      query: {
        limit: 50,
        before: reset ? undefined : rows.value.at(-1)?.id,
        actor: filters.actor || undefined,
        action: filters.action || undefined,
        result: filters.result
      }
    })
    rows.value = reset ? page : [...rows.value, ...page]
    done.value = page.length < 50
  } finally {
    loading.value = false
  }
}

await load(true)
let debounce: ReturnType<typeof setTimeout> | undefined
watch(filters, () => {
  clearTimeout(debounce)
  debounce = setTimeout(() => load(true), 300)
}, { deep: true })

const columns: TableColumn<AuditRow>[] = [
  { accessorKey: 'at', header: 'Time' },
  { accessorKey: 'actorName', header: 'Actor' },
  { accessorKey: 'action', header: 'Action' },
  { accessorKey: 'result', header: 'Result' },
  { id: 'resource', header: 'Resource' },
  { accessorKey: 'ip', header: 'IP' },
  { id: 'detail', header: 'Detail' }
]
const resultColor = { ok: 'success', denied: 'warning', error: 'error' } as const
</script>

<template>
  <UDashboardPanel id="audit">
    <template #header>
      <UDashboardNavbar title="Audit log" />
    </template>

    <template #body>
      <div class="flex flex-wrap gap-2">
        <UInput
          v-model="filters.actor"
          icon="i-lucide-user"
          placeholder="Actor"
        />
        <UInput
          v-model="filters.action"
          icon="i-lucide-search"
          placeholder="Action prefix, e.g. token."
        />
        <USelect
          v-model="filters.result"
          :items="['ok', 'denied', 'error']"
          placeholder="Any result"
          class="w-36"
        />
        <UButton
          v-if="filters.result"
          label="Clear"
          color="neutral"
          variant="ghost"
          @click="filters.result = undefined"
        />
      </div>

      <UTable
        :data="rows"
        :columns="columns"
        :loading="loading"
      >
        <template #at-cell="{ row }">
          <span class="whitespace-nowrap">{{ formatDate(row.original.at) }}</span>
        </template>
        <template #actorName-cell="{ row }">
          {{ row.original.actorName ?? '—' }} <span class="text-xs text-muted">{{ row.original.actorType }}</span>
        </template>
        <template #result-cell="{ row }">
          <UBadge
            :label="row.original.result"
            :color="resultColor[row.original.result]"
            variant="subtle"
          />
        </template>
        <template #resource-cell="{ row }">
          <span
            v-if="row.original.resourceType"
            class="text-xs"
          >{{ row.original.resourceType }}:{{ row.original.resourceId?.slice(0, 8) }}</span>
        </template>
        <template #detail-cell="{ row }">
          <code
            v-if="row.original.detail"
            class="text-xs text-muted"
          >{{ JSON.stringify(row.original.detail) }}</code>
        </template>
      </UTable>

      <div
        v-if="!done"
        class="flex justify-center"
      >
        <UButton
          label="Load more"
          color="neutral"
          variant="outline"
          :loading="loading"
          @click="load()"
        />
      </div>
    </template>
  </UDashboardPanel>
</template>
