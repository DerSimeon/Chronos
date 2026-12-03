<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

interface Row { id: string, stackId: string, stackName: string, name: string, cron: string, tz: string, action: string, enabled: boolean, nextRunAt: string | null }
const { t } = useI18n()
const { data, refresh } = await useFetch<Row[]>('/api/v1/schedules', { default: () => [] })
const { items, stackId, row } = useStackPick()
const activeRun = ref<string | null>(null)
const ACTION_KEY: Record<string, string> = { command: 'actionCommand', restart: 'actionRestart', redeploy: 'actionRedeploy', backup_files: 'actionBackupFiles', backup_pg: 'actionBackupPg' }
const columns = computed<TableColumn<Row>[]>(() => [
  { id: 'stack', header: t('schedules.colStack') },
  { accessorKey: 'name', header: t('schedules.colName') },
  { id: 'action', header: t('schedules.colAction') },
  { id: 'when', header: t('schedules.colWhen') },
  { id: 'next', header: t('schedules.colNext') }
])
async function ran(run: JobRun) {
  activeRun.value = run.id
  await refresh()
}
</script>

<template>
  <UDashboardPanel id="schedules">
    <template #header>
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-6 sm:px-7">
        <h1 class="text-[22px] font-semibold text-highlighted">
          {{ t('schedules.title') }}
        </h1>
        <span class="text-[13px] text-muted">{{ t('schedules.subtitle') }}</span>
      </div>
    </template>

    <template #body>
      <UTable
        :data="data"
        :columns="columns"
        class="overflow-x-auto"
        :ui="{ base: 'w-full min-w-[620px]' }"
      >
        <template #stack-cell="{ row: { original: s } }">
          <NuxtLink
            :to="{ query: { stack: s.stackId } }"
            class="font-mono text-highlighted hover:text-primary"
          >
            {{ s.stackName }}
          </NuxtLink>
        </template>
        <template #action-cell="{ row: { original: s } }">
          {{ t(`sched.${ACTION_KEY[s.action] ?? 'actionCommand'}`) }}
        </template>
        <template #when-cell="{ row: { original: s } }">
          <span class="font-mono text-toned">{{ s.cron }}</span>
          <span class="ms-2 text-xs text-muted">{{ s.tz }}</span>
        </template>
        <template #next-cell="{ row: { original: s } }">
          <span
            v-if="!s.enabled"
            class="text-muted"
          >{{ t('schedules.paused') }}</span>
          <span
            v-else-if="s.nextRunAt"
            class="font-mono"
            :title="formatDate(s.nextRunAt)"
          >{{ timeAgo(s.nextRunAt) }}</span>
        </template>
        <template #empty>
          <div class="py-6 text-center text-muted">
            {{ t('schedules.none') }}
          </div>
        </template>
      </UTable>

      <div
        v-if="items.length"
        class="flex flex-col gap-3"
      >
        <div class="flex flex-wrap items-center gap-3">
          <h2 class="text-base font-semibold text-highlighted">
            {{ t('schedules.forStack') }}
          </h2>
          <USelect
            v-model="stackId"
            :items="items"
            class="w-56 font-mono"
            :aria-label="t('schedules.forStack')"
          />
        </div>
        <ScheduleManager
          v-if="row"
          :key="row.stack.id"
          :stack-id="row.stack.id"
          :services="[...new Set(row.containers.map(c => c.service))].sort()"
          :primary-service="row.stack.primaryService"
          @ran="ran"
        />
      </div>

      <UModal
        :open="!!activeRun"
        :title="t('stack.runOutput')"
        :ui="{ content: 'max-w-4xl' }"
        @update:open="(v) => { if (!v) activeRun = null }"
      >
        <template #body>
          <RunOutput
            v-if="activeRun"
            :run-id="activeRun"
            @finished="() => refresh()"
          />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
