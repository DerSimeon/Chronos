<script setup lang="ts">
/** Live logs of one service over server-sent events. */
const props = defineProps<{ stackId: string, service: string }>()

const lines = ref<string[]>([])
const connected = ref(false)
const follow = ref(true)
const box = useTemplateRef('box')
let source: EventSource | undefined

function connect() {
  source?.close()
  lines.value = []
  source = new EventSource(`/api/v1/stacks/${props.stackId}/services/${encodeURIComponent(props.service)}/logs?tail=500`)
  source.onopen = () => (connected.value = true)
  source.onmessage = async (e) => {
    lines.value.push(e.data)
    if (lines.value.length > 5000) lines.value.splice(0, lines.value.length - 5000)
    if (follow.value) {
      await nextTick()
      box.value?.scrollTo({ top: box.value.scrollHeight })
    }
  }
  source.onerror = () => {
    connected.value = false
    source?.close()
  }
}

watch(() => [props.stackId, props.service], connect, { immediate: true })
onBeforeUnmount(() => source?.close())
</script>

<template>
  <div class="space-y-2">
    <div class="flex items-center gap-3 text-sm">
      <UBadge
        :label="connected ? 'live' : 'disconnected'"
        :color="connected ? 'success' : 'neutral'"
        variant="subtle"
      />
      <USwitch
        v-model="follow"
        label="Follow"
      />
      <UButton
        v-if="!connected"
        label="Reconnect"
        size="xs"
        color="neutral"
        variant="outline"
        @click="connect"
      />
    </div>
    <pre
      ref="box"
      class="h-[60vh] overflow-auto rounded bg-elevated p-3 font-mono text-xs whitespace-pre-wrap"
    >{{ lines.join('\n') }}</pre>
  </div>
</template>
