<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

/** Agents (MCP clients) the user signed in through the browser: what they may do, until when, and disconnect. */
interface Grant {
  id: string
  name: string
  scopes: string[]
  resourceIds: string[]
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
  kind: string
  clientHost: string | null
  grantExpiresAt: string | null
}

const { t } = useI18n()
const toast = useToast()
const { data, refresh } = await useFetch<Grant[]>('/api/v1/tokens', { default: () => [] })
// Active sign-ins only: a disconnected or lapsed agent has nothing left to manage.
const grants = computed(() => data.value.filter(g => g.kind === 'oauth' && !g.revokedAt && (!g.grantExpiresAt || new Date(g.grantExpiresAt) > new Date())))
const { data: stacks } = await useFetch<{ id: string, name: string }[]>('/api/v1/stacks', { default: () => [] })
const stackName = (id: string) => stacks.value.find(s => s.id === id)?.name ?? id.slice(0, 8)
const elevated = (s: string) => (AGENT_ELEVATED as readonly string[]).includes(s)
const connect = `claude mcp add --transport http chronos ${useRequestURL().origin}/mcp`

const columns = computed<TableColumn<Grant>[]>(() => [
  { accessorKey: 'name', header: t('agents.colAgent') },
  { accessorKey: 'scopes', header: t('tokens.colScopes'), meta: wideOnly },
  { accessorKey: 'lastUsedAt', header: t('tokens.colLastUsed'), meta: wideOnly },
  { accessorKey: 'grantExpiresAt', header: t('agents.colUntil'), meta: wideOnly },
  { id: 'actions' }
])

async function disconnect(g: Grant) {
  try {
    await $fetch(`/api/v1/tokens/${g.id}`, { method: 'DELETE' })
    toast.add({ title: t('agents.disconnected', { name: g.name }), color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('agents.disconnectFailed'), description: errorMessage(e), color: 'error' })
  }
}

async function copy() {
  await navigator.clipboard.writeText(connect)
  toast.add({ title: t('tokens.copied'), color: 'success' })
}
</script>

<template>
  <DeckPanel :title="t('agents.title')">
    <p class="max-w-3xl text-xs text-muted">
      {{ t('agents.intro') }}
    </p>
    <div class="mt-2 flex max-w-3xl items-center gap-2">
      <code class="flex-1 truncate rounded-sm border border-default bg-elevated px-2 py-1 font-mono text-xs text-toned">{{ connect }}</code>
      <UButton
        icon="i-lucide-copy"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="t('tokens.copy')"
        @click="copy"
      />
    </div>
    <UTable
      :data="grants"
      :columns="columns"
      class="mt-3"
    >
      <template #name-cell="{ row }">
        <span class="text-highlighted">{{ row.original.name }}</span>
        <span class="block font-mono text-xs text-muted">{{ row.original.clientHost }} · {{ t('agents.since', { date: formatDate(row.original.createdAt).slice(0, 10) }) }}</span>
      </template>
      <template #scopes-cell="{ row }">
        <div class="flex max-w-md flex-wrap gap-1 font-mono text-[11px]">
          <span
            v-for="s in row.original.scopes"
            :key="s"
            class="border px-1"
            :class="elevated(s) ? 'border-warning/50 text-warning' : 'border-default text-toned'"
          >{{ s }}</span>
          <span
            v-for="id in row.original.resourceIds"
            :key="id"
            class="border border-info/50 px-1 text-info"
          >{{ stackName(id) }}</span>
        </div>
      </template>
      <template #lastUsedAt-cell="{ row }">
        <span
          class="font-mono text-xs text-muted"
          :title="formatDate(row.original.lastUsedAt)"
        >{{ row.original.lastUsedAt ? timeAgo(row.original.lastUsedAt) : t('common.never') }}</span>
      </template>
      <template #grantExpiresAt-cell="{ row }">
        <span class="font-mono text-xs text-muted">{{ row.original.grantExpiresAt ? formatDate(row.original.grantExpiresAt).slice(0, 10) : t('common.never') }}</span>
      </template>
      <template #actions-cell="{ row }">
        <div class="flex justify-end">
          <UButton
            :label="t('agents.disconnect')"
            color="neutral"
            variant="ghost"
            size="xs"
            class="hover:text-error"
            @click="disconnect(row.original)"
          />
        </div>
      </template>
      <template #empty>
        <span class="label-caps text-dimmed">{{ t('agents.none') }}</span>
      </template>
    </UTable>
  </DeckPanel>
</template>
