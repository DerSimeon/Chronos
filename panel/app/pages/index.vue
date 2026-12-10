<script setup lang="ts">
const { can } = useScopes()
const { t } = useI18n()
const route = useRoute()
const { rows, counts } = useFleet()
const { stats, history } = await useHost()
const { data: events } = await useFetch<{ id: string, at: string, actorName: string | null, action: string, result: string, resourceType: string | null, resourceId: string | null }[]>('/api/v1/audit', {
  query: { limit: 8 }, default: () => [], immediate: can('admin:audit')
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

const pct = (a: number, b: number) => `${Math.round(a / b * 100)}%`
const kpis = computed(() => {
  const s = stats.value
  const list: { label: string, value: string, sub: string, values: number[], max: number, color: string }[] = [
    { label: t('overview.kpiStacks'), value: `${counts.value.up}/${counts.value.total}`, sub: counts.value.caution + counts.value.fault ? t('overview.needAttention', { n: counts.value.caution + counts.value.fault }) : '', values: [counts.value.up, counts.value.up], max: Math.max(1, counts.value.total), color: '#3FB950' }
  ]
  if (s) {
    list.push(
      { label: t('overview.kpiCpu'), value: `${s.cpuPercent.toFixed(0)}%`, sub: t('overview.reserved', { n: `${+s.allocation.cpus.toFixed(2)}/${s.allocation.budget.cpus ?? s.cores}` }), values: history.value.cpu, max: 100, color: '#7CC4FA' },
      { label: t('overview.kpiMem'), value: `${shortBytes(s.memoryBytes)}`, sub: `${pct(s.memoryBytes, s.memoryTotalBytes)} · ${shortBytes(s.memoryTotalBytes)}`, values: history.value.mem, max: 100, color: '#B79CFF' }
    )
    if (s.diskTotalBytes) list.push({ label: t('overview.kpiDisk'), value: shortBytes(s.diskBytes!), sub: `${pct(s.diskBytes!, s.diskTotalBytes)} · ${shortBytes(s.diskTotalBytes)}`, values: history.value.disk, max: 100, color: '#56D364' })
  }
  return list
})

const filter = ref<FleetFilter>(FLEET_FILTERS.includes(route.query.filter as FleetFilter) ? route.query.filter as FleetFilter : 'all')
const filters = computed(() => FLEET_FILTERS.map(f => ({ f, label: t(`filter.${f}`), count: rows.value.filter(r => matchesFilter(r.lamp, f)).length })))
const cards = computed(() => rows.value.filter(r => matchesFilter(r.lamp, filter.value)))
const lampLabel = (l: Lamp) => t(`lamp.${l}`)

// Per-stack CPU/memory history, sampled by the server every 15 s (last 10 minutes).
const { data: usage, refresh: refreshUsage } = await useFetch<Record<string, { cpu: number[], mem: number[] }>>('/api/v1/usage', {
  default: () => ({}), immediate: can('stack:read')
})
onMounted(() => {
  if (!can('stack:read')) return
  const timer = setInterval(() => void refreshUsage(), 15_000)
  onBeforeUnmount(() => clearInterval(timer))
})
/** CPU scaled to one core (or more when busier); memory to the stack's limit, else 125 % of its peak. */
function cardUsage(c: { stack: Stack, lamp: Lamp }) {
  const u = usage.value[c.stack.id]
  if (!u || c.lamp === 'off') return null
  const memMax = c.stack.memoryLimitMb ? c.stack.memoryLimitMb * 1024 * 1024 : Math.max(1, ...u.mem) * 1.25
  return {
    cpu: { values: u.cpu, max: Math.max(100, ...u.cpu), now: `${(u.cpu.at(-1) ?? 0).toFixed(0)}%` },
    mem: { values: u.mem, max: memMax, now: shortBytes(u.mem.at(-1) ?? 0) }
  }
}
</script>

<template>
  <UDashboardPanel id="overview">
    <template #header>
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-6 sm:px-7">
        <h1 class="text-[22px] font-semibold text-highlighted">
          {{ greeting }}
        </h1>
        <span
          v-if="can('stack:read') && counts.total"
          class="text-[13px] text-muted"
        >{{ summary }}</span>
      </div>
    </template>

    <template #body>
      <div class="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
        <div
          v-for="k in kpis"
          :key="k.label"
          class="card flex flex-col gap-1 p-4"
        >
          <div class="flex justify-between gap-2 text-xs text-muted">
            <span>{{ k.label }}</span><span class="truncate">{{ k.sub }}</span>
          </div>
          <div class="font-mono text-[26px] font-semibold tracking-tight text-highlighted">
            {{ k.value }}
          </div>
          <SparkLine
            :values="k.values"
            :max="k.max"
            :color="k.color"
            :label="t('overview.spark', { label: k.label })"
          />
        </div>
      </div>

      <div class="flex flex-wrap gap-4">
        <section
          v-if="can('stack:read')"
          class="card min-w-0 flex-[3_1_380px] overflow-hidden"
        >
          <div class="flex items-center gap-2 px-4 py-3.5">
            <h2 class="text-sm font-semibold text-highlighted">
              {{ t('overview.attention') }}
            </h2>
            <span class="text-xs text-muted">{{ attention.length }}</span>
          </div>
          <div
            v-for="a in attention"
            :key="a.stack.id"
            class="flex items-center gap-3 border-t border-muted px-4 py-3"
          >
            <span
              class="min-w-16 text-[11px] font-semibold tracking-wide uppercase"
              :class="lampText[a.lamp]"
            >{{ lampLabel(a.lamp) }}</span>
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="font-mono text-highlighted">{{ a.stack.name }}</span>
              <span class="text-xs wrap-anywhere text-muted">{{ stackIssues(a.containers).map(i => `${i.container.service}: ${lampReason(t, i.container)}`).join(' · ') }}</span>
            </span>
            <UButton
              :to="`/stacks/${a.stack.id}`"
              :label="t('overview.open')"
              color="neutral"
              variant="outline"
              size="sm"
            />
          </div>
          <div
            v-if="!attention.length"
            class="border-t border-muted px-4 py-3.5 text-[13px] text-success"
          >
            {{ t('overview.allClear') }}
          </div>
        </section>

        <section
          v-if="can('admin:audit')"
          class="card min-w-0 flex-[2_1_300px] overflow-hidden"
        >
          <div class="flex items-center justify-between px-4 py-3.5">
            <h2 class="text-sm font-semibold text-highlighted">
              {{ t('overview.recent') }}
            </h2>
            <ULink
              to="/audit"
              class="text-xs text-primary"
            >
              {{ t('overview.auditLink') }}
            </ULink>
          </div>
          <div
            v-for="e in events"
            :key="e.id"
            class="flex gap-2.5 border-t border-muted px-4 py-2.5 text-[13px]"
          >
            <span
              class="min-w-15 font-mono text-xs text-muted"
              :title="formatDate(e.at)"
            >{{ formatDate(e.at).slice(11, 16) }}</span>
            <span class="min-w-0 flex-1 truncate">
              <span class="text-[#9FD3FB]">{{ e.actorName ?? '—' }}</span>
              <span
                class="ms-1.5 font-mono text-xs"
                :class="e.result === 'ok' ? 'text-toned' : e.result === 'denied' ? 'text-warning' : 'text-error'"
              >{{ e.action }}</span>
            </span>
          </div>
          <div
            v-if="!events.length"
            class="border-t border-muted px-4 py-3 text-[13px] text-muted"
          >
            {{ t('overview.noEvents') }}
          </div>
        </section>
      </div>

      <section
        v-if="can('stack:read')"
        class="flex flex-col gap-3"
      >
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="me-2 text-base font-semibold text-highlighted">
            {{ t('overview.stacksHeading') }}
          </h2>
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
            size="sm"
            class="ms-auto"
          />
        </div>
        <div class="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
          <NuxtLink
            v-for="c in cards"
            :key="c.stack.id"
            :to="`/stacks/${c.stack.id}`"
            class="card flex flex-col gap-2.5 px-4 py-3.5 transition-colors hover:border-accented focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span class="flex w-full items-center gap-2">
              <span
                class="size-2 rounded-full"
                :class="lampTone[c.lamp].lamp"
              />
              <span class="truncate font-mono font-medium text-highlighted">{{ c.stack.name }}</span>
              <span
                class="ms-auto text-xs"
                :class="lampText[c.lamp]"
              >{{ lampLabel(c.lamp) }}</span>
            </span>
            <span
              v-if="issueSummary(t, c.containers)"
              class="text-xs wrap-anywhere"
              :class="lampText[c.lamp]"
            >{{ issueSummary(t, c.containers) }}</span>
            <span class="text-xs text-muted">
              {{ c.stack.templateSlug ?? t('stacks.raw') }} · {{ t('stacks.services', { n: c.containers.length }) }}<template v-if="stackPorts(c.containers).length"> · <span class="font-mono">{{ stackPorts(c.containers).join(' ') }}</span></template>
            </span>
            <span
              v-if="cardUsage(c)"
              class="grid grid-cols-2 gap-3"
            >
              <span
                v-for="m in (['cpu', 'mem'] as const)"
                :key="m"
                class="flex flex-col"
              >
                <span class="flex justify-between text-[11px] text-muted">
                  <span>{{ t(`overview.card.${m}`) }}</span>
                  <span class="font-mono text-toned">{{ cardUsage(c)![m].now }}</span>
                </span>
                <SparkLine
                  :values="cardUsage(c)![m].values"
                  :max="cardUsage(c)![m].max"
                  :color="m === 'cpu' ? '#7CC4FA' : '#B79CFF'"
                  :label="t('overview.spark', { label: `${c.stack.name} ${t(`overview.card.${m}`)}` })"
                  class="h-6!"
                />
              </span>
            </span>
          </NuxtLink>
          <div
            v-if="!cards.length"
            class="text-[13px] text-muted"
          >
            {{ filter === 'all' ? t('overview.noStacks') : t('stacks.noMatch') }}
          </div>
        </div>
      </section>
    </template>
  </UDashboardPanel>
</template>
