<script setup lang="ts">
const { can } = useScopes()
const { t } = useI18n()
const { rows, counts, refresh } = useFleet()
const { data: ping } = await useFetch<{ ok: boolean, version?: string, apiVersion?: string, error?: string }>('/api/v1/node/ping', { key: 'node-ping', immediate: can('node:read') })
const { data: events } = await useFetch<{ id: string, at: string, actorName: string | null, action: string, result: string, resourceType: string | null }[]>('/api/v1/audit', {
  query: { limit: 12 }, default: () => [], immediate: can('admin:audit')
})

const attention = computed(() => rows.value.filter(r => r.lamp === 'fault' || r.lamp === 'caution'))
const { user } = useUserSession()
// Hour in the display timezone (same on server and client, see plugins/timezone.ts).
const hour = Number(new Date().toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: useNuxtApp().$displayTz as string | undefined }))
const greetKey = hour < 5 ? 'greetNight' : hour < 12 ? 'greetMorning' : hour < 18 ? 'greetAfternoon' : 'greetEvening'
const greeting = computed(() => t(`overview.${greetKey}`, { name: user.value?.displayName || user.value?.username || '' }))
const summary = computed(() => attention.value.length
  ? t('overview.summaryAttention', { up: counts.value.up, total: counts.value.total, n: attention.value.length })
  : t('overview.summary', { up: counts.value.up, total: counts.value.total }))
const tiles = computed(() => [
  { label: t('overview.docker'), value: !ping.value ? '—' : ping.value.ok ? ping.value.version! : t('overview.unreachable'), lamp: (!ping.value ? 'off' : ping.value.ok ? 'ok' : 'fault') as Lamp },
  { label: t('overview.stacksUp'), value: `${counts.value.up}/${counts.value.total}`, lamp: (counts.value.total ? 'ok' : 'off') as Lamp },
  { label: t('lamp.caution'), value: String(counts.value.caution), lamp: (counts.value.caution ? 'caution' : 'off') as Lamp },
  { label: t('lamp.fault'), value: String(counts.value.fault), lamp: (counts.value.fault ? 'fault' : 'off') as Lamp }
])
</script>

<template>
  <UDashboardPanel id="overview">
    <template #header>
      <UDashboardNavbar :title="t('overview.title')" />
    </template>

    <template #body>
      <div class="space-y-0.5">
        <h1 class="text-2xl font-semibold tracking-tight text-highlighted">
          {{ greeting }}<span class="text-primary">.</span>
        </h1>
        <p
          v-if="can('stack:read') && counts.total"
          class="text-sm text-muted"
        >
          {{ summary }}
        </p>
      </div>
      <div class="grid grid-cols-2 gap-1.5 lg:grid-cols-4">
        <div
          v-for="tile in tiles"
          :key="tile.label"
          class="flex flex-col gap-1 rounded-sm border px-3 py-2"
          :class="tile.lamp === 'ok' || tile.lamp === 'off' ? 'border-default' : lampTone[tile.lamp].tile"
        >
          <span class="flex items-center gap-2">
            <span
              class="size-1.5 rounded-full"
              :class="lampTone[tile.lamp].lamp"
            />
            <span class="label-caps text-muted">{{ tile.label }}</span>
          </span>
          <span
            class="font-mono text-xl tabular-nums"
            :class="tile.lamp === 'caution' || tile.lamp === 'fault' ? lampTone[tile.lamp].text : 'text-highlighted'"
          >{{ tile.value }}</span>
        </div>
      </div>

      <section
        v-if="can('node:read')"
        class="space-y-1.5"
      >
        <h2 class="label-caps text-muted">
          {{ t('overview.host') }}
        </h2>
        <HostGauges />
      </section>

      <section
        v-if="can('stack:read')"
        class="space-y-1.5"
      >
        <h2 class="label-caps text-muted">
          {{ t('overview.attention') }}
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
          <span class="label-caps text-success">{{ t('overview.nominal') }}</span>
          <span class="font-mono text-xs text-muted">{{ t('overview.runningDown', { up: counts.up, down: counts.total - counts.up }) }}</span>
        </div>
      </section>

      <div class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <section
          v-if="can('stack:read')"
          class="min-w-0 space-y-1.5"
        >
          <div class="flex items-center justify-between">
            <h2 class="label-caps text-muted">
              {{ t('overview.allStacks') }}
            </h2>
            <ULink
              to="/stacks"
              class="label-caps text-muted hover:text-highlighted"
            >{{ t('overview.openBoard') }}</ULink>
          </div>
          <StackBoard
            :rows="rows"
            compact
            @changed="refresh"
          >
            <template #empty>
              <div class="flex h-9 items-center gap-3 px-3">
                <span class="label-caps text-muted">{{ t('overview.noStacks') }}</span>
                <ULink
                  v-if="can('stack:create')"
                  to="/stacks/new"
                  class="label-caps text-primary"
                >{{ t('overview.newStack') }}</ULink>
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
              {{ t('overview.recent') }}
            </h2>
            <ULink
              to="/audit"
              class="label-caps text-muted hover:text-highlighted"
            >{{ t('overview.auditLink') }}</ULink>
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
              {{ t('overview.noEvents') }}
            </li>
          </ol>
        </section>
      </div>
    </template>
  </UDashboardPanel>
</template>
