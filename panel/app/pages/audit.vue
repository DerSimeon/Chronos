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

const { t } = useI18n()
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

const columns = computed<TableColumn<AuditRow>[]>(() => [
  { accessorKey: 'at', header: t('audit.time') },
  { accessorKey: 'actorName', header: t('audit.actor') },
  { accessorKey: 'action', header: t('audit.action'), meta: wideOnly },
  { accessorKey: 'result', header: t('audit.result') },
  { id: 'resource', header: t('audit.resource'), meta: wideOnly },
  { accessorKey: 'ip', header: t('audit.ip'), meta: wideOnly },
  { id: 'detail', header: t('audit.detail'), meta: wideOnly }
])
const resultTone = { ok: '', denied: 'text-warning', error: 'text-error' } as const
const expanded = ref(new Set<string>())
function toggle(id: string) {
  const s = new Set(expanded.value)
  if (!s.delete(id)) s.add(id)
  expanded.value = s
}
</script>

<template>
  <UDashboardPanel id="audit">
    <template #header>
      <UDashboardNavbar :title="t('audit.title')" />
    </template>

    <template #body>
      <div class="flex flex-wrap gap-2">
        <UInput
          v-model="filters.actor"
          icon="i-lucide-user"
          :placeholder="t('audit.actor')"
          size="sm"
          :ui="{ base: 'font-mono' }"
        />
        <UInput
          v-model="filters.action"
          icon="i-lucide-search"
          :placeholder="t('audit.actionPrefix')"
          size="sm"
          :ui="{ base: 'font-mono' }"
        />
        <USelect
          v-model="filters.result"
          :items="(['ok', 'denied', 'error'] as const).map(r => ({ label: t(`audit.${r}`), value: r }))"
          :placeholder="t('audit.anyResult')"
          size="sm"
          class="w-32"
        />
        <UButton
          v-if="filters.result"
          :label="t('audit.clear')"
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
          <span
            class="whitespace-nowrap font-mono text-xs text-muted"
            :title="formatDate(row.original.at)"
          ><span class="max-sm:hidden">{{ formatDate(row.original.at).slice(0, 11) }}</span>{{ formatDate(row.original.at).slice(11) }}</span>
        </template>
        <template #actorName-cell="{ row }">
          <span class="font-mono text-highlighted">{{ row.original.actorName ?? '—' }}</span>
          <span class="ms-1.5 label-caps text-dimmed max-sm:hidden">{{ row.original.actorType }}</span>
          <span class="block font-mono text-xs text-muted sm:hidden">{{ row.original.action }}</span>
        </template>
        <template #action-cell="{ row }">
          <span class="font-mono">{{ row.original.action }}</span>
        </template>
        <template #result-cell="{ row }">
          <span
            v-if="row.original.result !== 'ok'"
            class="flex items-center gap-1.5 label-caps"
            :class="resultTone[row.original.result]"
          ><span
            class="size-1.5 rounded-full"
            :class="row.original.result === 'error' ? 'bg-error' : 'bg-warning'"
          />{{ t(`audit.${row.original.result}`) }}</span>
          <span
            v-else
            class="text-dimmed"
            aria-label="ok"
          >·</span>
        </template>
        <template #ip-cell="{ row }">
          <span class="font-mono text-xs text-muted">{{ row.original.ip ?? '' }}</span>
        </template>
        <template #resource-cell="{ row }">
          <span
            v-if="row.original.resourceType"
            class="font-mono text-xs text-muted"
          >{{ row.original.resourceType }}:{{ row.original.resourceId?.slice(0, 8) }}</span>
        </template>
        <template #detail-cell="{ row }">
          <button
            v-if="row.original.detail"
            type="button"
            class="block max-w-[18rem] text-left font-mono text-xs text-muted hover:text-toned"
            :class="expanded.has(row.original.id) ? 'whitespace-pre-wrap break-all' : 'truncate'"
            :aria-expanded="expanded.has(row.original.id)"
            @click="toggle(row.original.id)"
            v-text="expanded.has(row.original.id) ? JSON.stringify(row.original.detail, null, 2) : JSON.stringify(row.original.detail)"
          />
        </template>
      </UTable>

      <div
        v-if="!done"
        class="flex justify-center"
      >
        <UButton
          :label="t('audit.loadMore')"
          color="neutral"
          variant="outline"
          :loading="loading"
          @click="load()"
        />
      </div>
    </template>
  </UDashboardPanel>
</template>
