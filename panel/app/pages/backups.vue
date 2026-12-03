<script setup lang="ts">
const { t } = useI18n()
const { can } = useScopes()
const { items, stackId, row } = useStackPick()
const activeRun = ref<string | null>(null)
</script>

<template>
  <UDashboardPanel id="backups">
    <template #header>
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-6 sm:px-7">
        <h1 class="text-[22px] font-semibold text-highlighted">
          {{ t('backups.title') }}
        </h1>
        <span class="text-[13px] text-muted">{{ t('backups.subtitle') }}</span>
      </div>
    </template>

    <template #body>
      <div
        v-if="items.length"
        class="flex flex-col"
      >
        <UFormField :label="t('backups.forStack')">
          <USelect
            v-model="stackId"
            :items="items"
            class="w-56 font-mono"
          />
        </UFormField>
        <BackupManager
          v-if="row"
          :key="row.stack.id"
          :stack-id="row.stack.id"
          @ran="(r) => (activeRun = r.id)"
        />
      </div>
      <p
        v-else
        class="text-muted"
      >
        {{ t('overview.noStacks') }}
      </p>

      <OffsiteSettings
        v-if="can('admin:offsite')"
        class="max-w-4xl"
      />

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
          />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
