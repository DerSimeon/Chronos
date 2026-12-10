<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

const { rows, counts, refresh } = useFleet()
const { can } = useScopes()
const { t } = useI18n()
const route = useRoute()
const { busy, power } = useStackPower(refresh)

type Row = (typeof rows.value)[number]
const q = ref('')
const filter = ref<FleetFilter>(FLEET_FILTERS.includes(route.query.filter as FleetFilter) ? route.query.filter as FleetFilter : 'all')
const filters = computed(() => FLEET_FILTERS.map(f => ({ f, label: t(`filter.${f}`), count: rows.value.filter(r => matchesFilter(r.lamp, f)).length })))
const shown = computed(() => {
  const s = q.value.trim().toLowerCase()
  return rows.value.filter(r => matchesFilter(r.lamp, filter.value) && (!s || `${r.stack.name} ${r.stack.slug} ${r.stack.templateSlug ?? ''}`.toLowerCase().includes(s)))
})
const columns = computed<TableColumn<Row>[]>(() => [
  { id: 'name', header: t('stacks.colStack') },
  { id: 'template', header: t('stacks.colTemplate') },
  { id: 'status', header: t('stacks.colStatus') },
  { id: 'ports', header: t('stacks.colPorts') },
  { id: 'actions', header: () => h('span', { class: 'sr-only' }, t('stacks.colActions')) }
])
</script>

<template>
  <UDashboardPanel id="stacks">
    <template #header>
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-6 sm:px-7">
        <h1 class="text-[22px] font-semibold text-highlighted">
          {{ t('stacks.title') }}
        </h1>
        <span class="text-[13px] text-muted">{{ t('stacks.upCount', { up: counts.up, total: counts.total }) }}</span>
      </div>
    </template>

    <template #body>
      <div class="flex flex-wrap items-center gap-2">
        <UInput
          v-model="q"
          icon="i-lucide-search"
          :placeholder="t('stacks.filterPlaceholder')"
          :aria-label="t('stacks.filterLabel')"
          class="w-full sm:w-70"
        />
        <UButton
          v-for="f in filters"
          :key="f.f"
          size="sm"
          :color="filter === f.f ? 'primary' : 'neutral'"
          :variant="filter === f.f ? 'soft' : 'outline'"
          :aria-pressed="filter === f.f"
          class="rounded-full"
          @click="filter = f.f"
        >
          {{ f.label }} <span class="text-muted">{{ f.count }}</span>
        </UButton>
        <UButton
          v-if="can('stack:create')"
          to="/stacks/new"
          icon="i-lucide-plus"
          :label="t('stacks.new')"
          class="ms-auto"
        />
      </div>

      <UTable
        :data="shown"
        :columns="columns"
        class="overflow-x-auto"
        :ui="{ base: 'w-full min-w-[640px]' }"
      >
        <template #name-cell="{ row }">
          <NuxtLink
            :to="`/stacks/${row.original.stack.id}`"
            class="font-mono font-medium text-highlighted hover:text-primary"
          >
            {{ row.original.stack.name }}
          </NuxtLink>
        </template>
        <template #template-cell="{ row }">
          <span class="text-toned">{{ row.original.stack.templateSlug ?? t('stacks.raw') }}</span>
        </template>
        <template #status-cell="{ row }">
          <span
            class="inline-flex items-center gap-1.5"
            :class="lampText[row.original.lamp]"
          >
            <span
              class="size-1.75 rounded-full"
              :class="lampTone[row.original.lamp].lamp"
            />{{ t(`lamp.${row.original.lamp}`) }}
          </span>
          <span
            v-if="issueSummary(t, row.original.containers)"
            class="block max-w-72 text-xs whitespace-normal text-muted wrap-anywhere"
          >{{ issueSummary(t, row.original.containers) }}</span>
        </template>
        <template #ports-cell="{ row }">
          <span class="font-mono text-toned">{{ stackPorts(row.original.containers).join(' ') || '—' }}</span>
        </template>
        <template #actions-cell="{ row }">
          <div class="flex justify-end gap-1.5">
            <UButton
              v-if="can('stack:deploy')"
              size="sm"
              color="neutral"
              variant="outline"
              class="min-w-16 justify-center"
              :loading="busy === row.original.stack.id"
              :label="row.original.lamp === 'off' ? t('stacks.start') : t('stacks.stop')"
              @click="power(row.original.stack, row.original.lamp === 'off' ? 'up' : 'down')"
            />
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              :to="`/stacks/${row.original.stack.id}`"
              :label="t('stacks.open')"
            />
          </div>
        </template>
        <template #empty>
          <div class="py-6 text-center text-muted">
            {{ q || filter !== 'all' ? t('stacks.noMatch') : t('overview.noStacks') }}
          </div>
        </template>
      </UTable>
    </template>
  </UDashboardPanel>
</template>
