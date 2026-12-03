<script setup lang="ts">
/**
 * Gauge column ("tape") for one service: segmented bars for CPU and memory, network rates, and
 * 60-second sparklines. Live over server-sent events, about one sample a second.
 */
const props = defineProps<{ stackId: string, service: string }>()
const { t } = useI18n()
interface Sample { cpuPercent: number, memoryBytes: number, memoryLimitBytes: number, netRxBytes: number, netTxBytes: number }

const WINDOW = 60
const last = ref<Sample | null>(null)
const cpu = ref<number[]>([])
const mem = ref<number[]>([])
const rx = ref<number[]>([])
const tx = ref<number[]>([])
let prev: { s: Sample, t: number } | null = null
let source: EventSource | undefined
let retries = 0
let retryTimer: ReturnType<typeof setTimeout> | undefined

const push = (arr: Ref<number[]>, v: number) => {
  arr.value = [...arr.value.slice(-(WINDOW - 1)), v]
}

function connect() {
  if (import.meta.server) return
  clearTimeout(retryTimer)
  source?.close()
  last.value = null
  prev = null
  for (const a of [cpu, mem, rx, tx]) a.value = []
  source = new EventSource(`/api/v1/stacks/${props.stackId}/services/${encodeURIComponent(props.service)}/stats`)
  source.onmessage = (e) => {
    const s = JSON.parse(e.data) as Sample
    const t = performance.now()
    push(cpu, s.cpuPercent)
    push(mem, s.memoryBytes)
    if (prev) {
      const dt = Math.max(0.1, (t - prev.t) / 1000)
      push(rx, Math.max(0, (s.netRxBytes - prev.s.netRxBytes) / dt))
      push(tx, Math.max(0, (s.netTxBytes - prev.s.netTxBytes) / dt))
    }
    prev = { s, t }
    last.value = s
    retries = 0
  }
  source.onerror = () => {
    source?.close()
    retryTimer = setTimeout(connect, Math.min(30_000, 2000 * 2 ** retries++))
  }
}
watch(() => [props.stackId, props.service], connect, { immediate: true })
onBeforeUnmount(() => {
  clearTimeout(retryTimer)
  source?.close()
})

/** SVG polyline points for a 0..max series in a 100x24 box. */
function spark(values: number[], max?: number) {
  const top = max ?? Math.max(1, ...values)
  // Newest sample at the right edge, history scrolls left (chart-recorder style).
  const offset = WINDOW - values.length
  return values.map((v, i) => `${((offset + i) / (WINDOW - 1)) * 100},${24 - (Math.min(v, top) / top) * 22 - 1}`).join(' ')
}

const gauges = computed(() => {
  const s = last.value
  if (!s) return []
  return [
    { label: 'CPU', value: `${s.cpuPercent.toFixed(0)}%`, fraction: s.cpuPercent / 100, series: spark(cpu.value, 100) },
    { label: 'MEM', value: `${shortBytes(s.memoryBytes)} / ${shortBytes(s.memoryLimitBytes)}`, fraction: s.memoryLimitBytes ? s.memoryBytes / s.memoryLimitBytes : 0, series: spark(mem.value, s.memoryLimitBytes || undefined) }
  ]
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <template v-if="last">
      <div
        v-for="g in gauges"
        :key="g.label"
        class="space-y-1.5"
      >
        <div class="flex items-baseline justify-between">
          <span class="label-caps text-muted">{{ g.label }}</span>
          <span class="font-mono text-xs text-highlighted">{{ g.value }}</span>
        </div>
        <GaugeBar :fraction="g.fraction" />
        <svg
          v-if="cpu.length > 1"
          viewBox="0 0 100 24"
          preserveAspectRatio="none"
          class="h-6 w-full text-muted"
          aria-hidden="true"
        >
          <line
            x1="0"
            y1="23.5"
            x2="100"
            y2="23.5"
            stroke="var(--ui-border-accented)"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <polyline
            :points="g.series"
            fill="none"
            stroke="currentColor"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
        </svg>
      </div>
      <div class="space-y-1.5">
        <div class="flex items-baseline justify-between">
          <span class="label-caps text-muted">NET</span>
          <span class="font-mono text-xs text-highlighted">↓{{ shortBytes(rx.at(-1) ?? 0) }}/s ↑{{ shortBytes(tx.at(-1) ?? 0) }}/s</span>
        </div>
        <svg
          v-if="rx.length > 1"
          viewBox="0 0 100 24"
          preserveAspectRatio="none"
          class="h-6 w-full"
          aria-hidden="true"
        >
          <line
            x1="0"
            y1="23.5"
            x2="100"
            y2="23.5"
            stroke="var(--ui-border-accented)"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <polyline
            :points="spark(rx, Math.max(1, ...rx, ...tx))"
            fill="none"
            class="stroke-info"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <polyline
            :points="spark(tx, Math.max(1, ...rx, ...tx))"
            fill="none"
            class="stroke-primary"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
        </svg>
        <div
          v-if="rx.length > 1"
          class="flex gap-3 font-mono text-[10px] text-muted"
        >
          <span class="text-info">— rx</span><span class="text-primary">— tx</span>
        </div>
      </div>
    </template>
    <div
      v-else
      class="label-caps text-dimmed"
    >
      {{ t('host.noTelemetry') }}
    </div>
  </div>
</template>
