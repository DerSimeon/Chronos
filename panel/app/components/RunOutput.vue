<script setup lang="ts">
/** Shows a job run's output, polling while it is still running. */
const props = defineProps<{ runId: string }>()
const emit = defineEmits<{ finished: [run: JobRun] }>()
const { t } = useI18n()

const run = ref<JobRun | null>(null)
const pre = useTemplateRef('pre')
let timer: ReturnType<typeof setTimeout> | undefined

async function poll() {
  run.value = await $fetch<JobRun>(`/api/v1/runs/${props.runId}`)
  await nextTick()
  pre.value?.scrollTo({ top: pre.value.scrollHeight })
  if (run.value.status === 'running') timer = setTimeout(poll, 1000)
  else emit('finished', run.value)
}

watch(() => props.runId, () => {
  clearTimeout(timer)
  poll()
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div class="space-y-2">
    <div
      v-if="run"
      class="flex items-center gap-2 text-sm"
    >
      <span
        class="label-caps"
        :class="run.status === 'failed' ? 'text-error' : run.status === 'running' ? 'text-info' : run.status === 'skipped' ? 'text-warning' : 'text-success'"
      >{{ t(`run.${run.status}`) }}</span>
      <span class="font-mono text-highlighted">{{ t(`action.${run.action}`) }}</span>
      <span class="font-mono text-xs text-muted">{{ run.actorName }} · {{ formatDate(run.startedAt) }}</span>
      <span
        v-if="run.exitCode !== null"
        class="text-muted"
      >· {{ t('run.exit', { code: run.exitCode }) }}</span>
    </div>
    <pre
      ref="pre"
      class="max-h-[60vh] overflow-auto rounded-sm border border-default bg-muted p-3 font-mono text-xs whitespace-pre-wrap"
    >{{ run?.output || '…' }}</pre>
  </div>
</template>
