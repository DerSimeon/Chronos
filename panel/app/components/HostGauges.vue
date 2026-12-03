<script setup lang="ts">
/** Whole-machine CPU, memory and data-disk gauges for the overview; polls every 5 s. */
interface NodeStats { cpuPercent: number, cores: number, memoryBytes: number, memoryTotalBytes: number, diskBytes: number | null, diskTotalBytes: number | null }
const { t } = useI18n()
const { data: s, refresh } = await useFetch<NodeStats>('/api/v1/node/stats', { key: 'node-stats' })
onMounted(() => {
  const t = setInterval(() => void refresh(), 5000)
  onBeforeUnmount(() => clearInterval(t))
})

const gauges = computed(() => {
  const v = s.value
  if (!v) return []
  return [
    { label: 'CPU', value: `${v.cpuPercent.toFixed(0)}%`, sub: t('host.cores', { n: v.cores }), fraction: v.cpuPercent / 100 },
    { label: 'MEM', value: `${shortBytes(v.memoryBytes)} / ${shortBytes(v.memoryTotalBytes)}`, sub: `${Math.round(v.memoryBytes / v.memoryTotalBytes * 100)}%`, fraction: v.memoryBytes / v.memoryTotalBytes },
    ...(v.diskTotalBytes
      ? [{ label: 'DISK', value: `${shortBytes(v.diskBytes!)} / ${shortBytes(v.diskTotalBytes)}`, sub: t('host.dataRoot'), fraction: v.diskBytes! / v.diskTotalBytes }]
      : [])
  ]
})
</script>

<template>
  <div class="grid gap-x-6 gap-y-3 rounded-sm border border-default px-3 py-2.5 sm:grid-cols-3">
    <div
      v-for="g in gauges"
      :key="g.label"
      class="space-y-1.5"
    >
      <div class="flex items-baseline gap-2">
        <span class="label-caps text-muted">{{ g.label }}</span>
        <span class="font-mono text-[11px] text-dimmed">{{ g.sub }}</span>
        <span class="ms-auto font-mono text-xs tabular-nums text-highlighted">{{ g.value }}</span>
      </div>
      <GaugeBar :fraction="g.fraction" />
    </div>
    <p
      v-if="!gauges.length"
      class="label-caps text-dimmed"
    >
      {{ t('host.noTelemetry') }}
    </p>
  </div>
</template>
