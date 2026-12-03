<script setup lang="ts">
const { can } = useScopes()
const { rows, counts, refresh } = useFleet()
const { data: ping } = await useFetch<{ ok: boolean, version?: string, apiVersion?: string, error?: string }>('/api/v1/node/ping', { key: 'node-ping', immediate: can('node:read') })
const { data: events } = await useFetch<{ id: string, at: string, actorName: string | null, action: string, result: string, resourceType: string | null }[]>('/api/v1/audit', {
  query: { limit: 12 }, default: () => [], immediate: can('admin:audit')
})

const attention = computed(() => rows.value.filter(r => r.lamp === 'fault' || r.lamp === 'caution'))
const tiles = computed(() => [
  { label: 'Docker', value: !ping.value ? '—' : ping.value.ok ? ping.value.version! : 'UNREACHABLE', lamp: (!ping.value ? 'off' : ping.value.ok ? 'ok' : 'fault') as Lamp },
  { label: 'Stacks up', value: `${counts.value.up}/${counts.value.total}`, lamp: (counts.value.total ? 'ok' : 'off') as Lamp },
  { label: 'Caution', value: String(counts.value.caution), lamp: (counts.value.caution ? 'caution' : 'off') as Lamp },
  { label: 'Fault', value: String(counts.value.fault), lamp: (counts.value.fault ? 'fault' : 'off') as Lamp }
])
</script>

<template>
  <UDashboardPanel id="overview">
    <template #header>
      <UDashboardNavbar title="Overview" />
    </template>

    <template #body>
      <div class="grid grid-cols-2 gap-1.5 lg:grid-cols-4">
        <div
          v-for="t in tiles"
          :key="t.label"
          class="flex flex-col gap-1 rounded-sm border px-3 py-2"
          :class="t.lamp === 'ok' || t.lamp === 'off' ? 'border-default' : lampTone[t.lamp].tile"
        >
          <span class="flex items-center gap-2">
            <span
              class="size-1.5 rounded-full"
              :class="lampTone[t.lamp].lamp"
            />
            <span class="label-caps text-muted">{{ t.label }}</span>
          </span>
          <span
            class="font-mono text-xl tabular-nums"
            :class="t.lamp === 'caution' || t.lamp === 'fault' ? lampTone[t.lamp].text : 'text-highlighted'"
          >{{ t.value }}</span>
        </div>
      </div>

      <section
        v-if="can('node:read')"
        class="space-y-1.5"
      >
        <h2 class="label-caps text-muted">
          Host
        </h2>
        <HostGauges />
      </section>

      <section
        v-if="can('stack:read')"
        class="space-y-1.5"
      >
        <h2 class="label-caps text-muted">
          Needs attention
        </h2>
        <StackBoard
          v-if="attention.length"
          :rows="attention"
          @changed="refresh"
        />
        <div
          v-else
          class="flex h-9 items-center gap-2 rounded-sm border border-default px-3"
        >
          <span class="size-1.5 rounded-full bg-success" />
          <span class="label-caps text-success">All nominal</span>
          <span class="font-mono text-xs text-muted">{{ counts.up }} running · {{ counts.total - counts.up }} down</span>
        </div>
      </section>

      <div class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <section
          v-if="can('stack:read')"
          class="min-w-0 space-y-1.5"
        >
          <div class="flex items-center justify-between">
            <h2 class="label-caps text-muted">
              All stacks
            </h2>
            <ULink
              to="/stacks"
              class="label-caps text-muted hover:text-highlighted"
            >Open board →</ULink>
          </div>
          <StackBoard
            :rows="rows"
            compact
            @changed="refresh"
          >
            <template #empty>
              <div class="flex h-9 items-center gap-3 px-3">
                <span class="label-caps text-muted">No stacks</span>
                <ULink
                  v-if="can('stack:create')"
                  to="/stacks/new"
                  class="label-caps text-primary"
                >+ New stack</ULink>
              </div>
            </template>
          </StackBoard>
        </section>

        <section
          v-if="can('admin:audit')"
          class="min-w-0 space-y-1.5"
        >
          <div class="flex items-center justify-between">
            <h2 class="label-caps text-muted">
              Recent activity
            </h2>
            <ULink
              to="/audit"
              class="label-caps text-muted hover:text-highlighted"
            >Audit log →</ULink>
          </div>
          <ol class="rounded-sm border border-default bg-muted px-3 py-2 font-mono text-xs leading-6">
            <li
              v-for="e in events"
              :key="e.id"
              class="flex gap-3"
            >
              <span
                class="shrink-0 text-dimmed"
                :title="formatDate(e.at)"
              >{{ formatDate(e.at).slice(11) }}</span>
              <span class="w-24 shrink-0 truncate text-muted">{{ e.actorName ?? '—' }}</span>
              <span
                class="truncate"
                :class="e.result === 'ok' ? 'text-toned' : e.result === 'denied' ? 'text-warning' : 'text-error'"
              >{{ e.action }}<template v-if="e.result !== 'ok'"> · {{ e.result.toUpperCase() }}</template></span>
            </li>
            <li
              v-if="!events.length"
              class="label-caps text-dimmed"
            >
              No events
            </li>
          </ol>
        </section>
      </div>
    </template>
  </UDashboardPanel>
</template>
