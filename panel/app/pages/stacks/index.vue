<script setup lang="ts">
const { rows, counts, refresh } = useFleet()
const { can } = useScopes()
const { t } = useI18n()
const filter = ref('')
const shown = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return q ? rows.value.filter(r => `${r.stack.name} ${r.stack.slug} ${r.stack.templateSlug ?? ''}`.toLowerCase().includes(q)) : rows.value
})
</script>

<template>
  <UDashboardPanel id="stacks">
    <template #header>
      <UDashboardNavbar :title="t('stacks.title')">
        <template #right>
          <span class="hidden font-mono text-xs text-muted sm:inline">{{ t('stacks.upCount', { up: counts.up, total: counts.total }) }}</span>
          <UInput
            v-model="filter"
            icon="i-lucide-search"
            :placeholder="t('stacks.filter')"
            size="sm"
            class="w-40"
            :aria-label="t('stacks.filterLabel')"
          />
          <UButton
            v-if="can('stack:create')"
            icon="i-lucide-plus"
            :label="t('stacks.new')"
            size="sm"
            to="/stacks/new"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <StackBoard
        :rows="shown"
        @changed="refresh"
      >
        <template #empty>
          <div class="flex h-11 items-center gap-3 border border-dashed border-default px-3">
            <span class="size-2 rounded-full bg-(--ui-text-dimmed)" />
            <span class="label-caps text-muted">{{ filter ? t('stacks.noMatch') : t('overview.noStacks') }}</span>
            <ULink
              v-if="!filter && can('stack:create')"
              to="/stacks/new"
              class="label-caps text-primary"
            >{{ t('overview.newStack') }}</ULink>
          </div>
        </template>
      </StackBoard>
    </template>
  </UDashboardPanel>
</template>
