<script setup lang="ts">
/** Live logs of one service over server-sent events, optionally with a console command bar. */
const props = defineProps<{ stackId: string, service: string, console?: boolean }>()
const toast = useToast()

const MAX_LINES = 5000
const lines = ref<LogLine[]>([])
const connected = ref(false)
const follow = ref(true)
const box = useTemplateRef('box')
let source: EventSource | undefined
// Retries after a dropped stream (panel restart, container replaced): 2 s, 4 s, ... up to 30 s.
let retries = 0
let retryTimer: ReturnType<typeof setTimeout> | undefined

function connect() {
  if (import.meta.server) return
  clearTimeout(retryTimer)
  source?.close()
  lines.value = []
  source = new EventSource(`/api/v1/stacks/${props.stackId}/services/${encodeURIComponent(props.service)}/logs?tail=500`)
  source.onopen = () => {
    connected.value = true
    retries = 0
  }
  source.onmessage = async (e) => {
    const line = cleanLogLine(e.data)
    if (line === null) return
    lines.value.push(toLogLine(line))
    if (lines.value.length > MAX_LINES) lines.value.splice(0, lines.value.length - MAX_LINES)
    if (follow.value) {
      await nextTick()
      box.value?.scrollTo({ top: box.value.scrollHeight })
    }
  }
  source.onerror = () => {
    connected.value = false
    source?.close()
    retryTimer = setTimeout(connect, Math.min(30_000, 2000 * 2 ** retries++))
  }
}

watch(() => [props.stackId, props.service], connect, { immediate: true })
onBeforeUnmount(() => {
  clearTimeout(retryTimer)
  source?.close()
})

/** Scrolling up pauses follow; scrolling back to the bottom resumes it. */
function onScroll() {
  const el = box.value
  if (el) follow.value = el.scrollHeight - el.scrollTop - el.clientHeight < 24
}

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

const toneClass = { error: 'text-error', warn: 'text-warning' } as const
</script>

<template>
  <div class="flex h-full min-h-80 flex-col rounded-sm border border-default bg-muted">
    <div class="flex items-center gap-3 border-b border-default px-3 py-1.5">
      <span class="label-caps text-muted">{{ console ? 'Console' : 'Logs' }}</span>
      <span class="font-mono text-xs text-dimmed">{{ service }}</span>
      <span class="ms-auto flex items-center gap-1.5">
        <span
          class="size-1.5 rounded-full"
          :class="connected ? 'bg-success' : 'bg-(--ui-text-dimmed)'"
        />
        <span
          class="label-caps"
          :class="connected ? 'text-success' : 'text-dimmed'"
        >{{ connected ? 'Live' : 'Offline' }}</span>
      </span>
      <UButton
        v-if="!follow"
        label="Follow"
        icon="i-lucide-arrow-down-to-line"
        size="xs"
        color="neutral"
        variant="ghost"
        @click="follow = true; box?.scrollTo({ top: box.scrollHeight })"
      />
      <UButton
        v-if="!connected"
        label="Reconnect"
        size="xs"
        color="neutral"
        variant="ghost"
        @click="connect"
      />
    </div>

    <div
      ref="box"
      class="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-xs leading-5"
      @scroll.passive="onScroll"
    >
      <div
        v-for="(l, i) in lines"
        :key="i"
        class="flex gap-3 whitespace-pre-wrap"
      >
        <span class="shrink-0 select-none text-dimmed">{{ l.time }}</span>
        <span
          class="w-10 shrink-0 select-none"
          :class="l.tone ? toneClass[l.tone] : 'text-dimmed'"
        >{{ l.level }}</span>
        <span
          class="min-w-0 break-all"
          :class="l.tone ? toneClass[l.tone] : ''"
        >{{ l.text }}</span>
      </div>
      <div
        v-if="!lines.length"
        class="label-caps text-dimmed"
      >
        No output yet
      </div>
    </div>

    <form
      v-if="console"
      class="flex items-center gap-2 border-t border-default px-3 py-2 focus-within:bg-elevated focus-within:shadow-[inset_2px_0_0_var(--ui-primary)]"
      @submit.prevent="send"
    >
      <span class="font-mono text-sm text-primary">&gt;</span>
      <input
        v-model="command"
        class="min-w-0 flex-1 bg-transparent font-mono text-sm text-highlighted outline-none placeholder:text-dimmed"
        placeholder="command, e.g. say hello"
        autocomplete="off"
        spellcheck="false"
        aria-label="Console command"
        @keydown.up.prevent="recall(-1)"
        @keydown.down.prevent="recall(1)"
      >
      <span class="hidden label-caps text-dimmed sm:inline">↵ send · ↑↓ history</span>
    </form>
  </div>
</template>
