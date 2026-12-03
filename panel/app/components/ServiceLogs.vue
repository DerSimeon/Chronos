<script setup lang="ts">
/** Live logs of one service over server-sent events, optionally with a console input. */
const props = defineProps<{ stackId: string, service: string, console?: boolean }>()
const toast = useToast()

const lines = ref<string[]>([])
const connected = ref(false)
const follow = ref(true)
const box = useTemplateRef('box')
let source: EventSource | undefined

function connect() {
  if (import.meta.server) return
  source?.close()
  lines.value = []
  source = new EventSource(`/api/v1/stacks/${props.stackId}/services/${encodeURIComponent(props.service)}/logs?tail=500`)
  source.onopen = () => (connected.value = true)
  source.onmessage = async (e) => {
    const line = cleanLogLine(e.data)
    if (line === null) return
    lines.value.push(line)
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

const command = ref('')
const history: string[] = []
let historyPos = 0
async function send() {
  const cmd = command.value.trim()
  if (!cmd) return
  try {
    await $fetch(`/api/v1/stacks/${props.stackId}/services/${encodeURIComponent(props.service)}/console`, { method: 'POST', body: { command: cmd } })
    history.push(cmd)
    historyPos = history.length
    command.value = ''
    follow.value = true
  } catch (e) {
    toast.add({ title: 'Command not sent', description: errorMessage(e), color: 'error' })
  }
}
function recall(step: number) {
  historyPos = Math.min(history.length, Math.max(0, historyPos + step))
  command.value = history[historyPos] ?? ''
}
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
    <form
      v-if="console"
      class="flex gap-2"
      @submit.prevent="send"
    >
      <UInput
        v-model="command"
        icon="i-lucide-chevron-right"
        placeholder="Type a command (e.g. say hello)"
        class="flex-1 font-mono"
        autocomplete="off"
        @keydown.up.prevent="recall(-1)"
        @keydown.down.prevent="recall(1)"
      />
      <UButton
        type="submit"
        label="Send"
        :disabled="!command.trim()"
      />
    </form>
  </div>
</template>
