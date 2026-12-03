<script setup lang="ts">
const { rows, counts, refresh } = useFleet()
const { can } = useScopes()
const filter = ref('')
const shown = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return q ? rows.value.filter(r => `${r.stack.name} ${r.stack.slug} ${r.stack.templateSlug ?? ''}`.toLowerCase().includes(q)) : rows.value
})
</script>

<template>
  <UDashboardPanel id="stacks">
    <template #header>
      <UDashboardNavbar title="Stacks">
        <template #right>
          <span class="hidden font-mono text-xs text-muted sm:inline">{{ counts.up }}/{{ counts.total }} up</span>
          <UInput
            v-model="filter"
            icon="i-lucide-search"
            placeholder="Filter"
            size="sm"
            class="w-40"
            aria-label="Filter stacks"
          />
          <UButton
            v-if="can('stack:create')"
            icon="i-lucide-plus"
            label="New stack"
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
            <span class="label-caps text-muted">{{ filter ? 'No match' : 'No stacks' }}</span>
            <ULink
              v-if="!filter && can('stack:create')"
              to="/stacks/new"
              class="label-caps text-primary"
            >+ New stack</ULink>
          </div>
        </template>
      </StackBoard>
    </template>
  </UDashboardPanel>
</template>
