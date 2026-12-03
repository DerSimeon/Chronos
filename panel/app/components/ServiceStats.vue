<script setup lang="ts">
/** CPU / memory / network of one service, live over server-sent events. */
const props = defineProps<{ stackId: string, service: string }>()
interface Sample { cpuPercent: number, memoryBytes: number, memoryLimitBytes: number, netRxBytes: number, netTxBytes: number }
const sample = ref<Sample | null>(null)
let source: EventSource | undefined

function connect() {
  if (import.meta.server) return
  source?.close()
  sample.value = null
  source = new EventSource(`/api/v1/stacks/${props.stackId}/services/${encodeURIComponent(props.service)}/stats`)
  source.onmessage = e => (sample.value = JSON.parse(e.data))
  source.onerror = () => source?.close()
}
watch(() => [props.stackId, props.service], connect, { immediate: true })
onBeforeUnmount(() => source?.close())

const mib = (b: number) => `${(b / 1024 / 1024).toFixed(0)} MiB`
</script>

<template>
  <div class="flex flex-wrap gap-x-6 gap-y-1 text-sm">
    <template v-if="sample">
      <span><span class="text-muted">CPU</span> {{ sample.cpuPercent.toFixed(1) }}%</span>
      <span><span class="text-muted">Memory</span> {{ mib(sample.memoryBytes) }} / {{ mib(sample.memoryLimitBytes) }}</span>
      <span><span class="text-muted">Net</span> ↓{{ mib(sample.netRxBytes) }} ↑{{ mib(sample.netTxBytes) }}</span>
    </template>
    <span
      v-else
      class="text-muted"
    >No stats (service not running)</span>
  </div>
</template>
