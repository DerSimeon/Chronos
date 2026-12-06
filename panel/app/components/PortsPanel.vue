<script setup lang="ts">
/** Host ports of a stack: template ports (switchable to internal only), compose ports (read-only here) and extra ports on the primary service. */
const props = defineProps<{ stack: Stack }>()
const emit = defineEmits<{ saved: [stack: Stack] }>()
const { t } = useI18n()
const { can } = useScopes()
const toast = useToast()

const canEdit = computed(() => can('stack:edit') && !!props.stack.primaryService)
const ports = computed(() => [...(props.stack.ports ?? [])].sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol)))
const protocols = [{ label: 'TCP', value: 'tcp' }, { label: 'UDP', value: 'udp' }]
// Internal = no host port; containers on the stack's networks still reach it on the container port.
const canToggle = computed(() => can('stack:edit') && !!props.stack.templateSlug)

const newPort = ref<number | undefined>()
const newProtocol = ref<'tcp' | 'udp'>('tcp')
const newPurpose = ref('')
const busy = ref(false)

async function call(fn: () => Promise<Stack>) {
  busy.value = true
  try {
    emit('saved', await fn())
    return true
  } catch (e) {
    toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
    return false
  } finally {
    busy.value = false
  }
}

async function add() {
  const ok = await call(() => $fetch<Stack>(`/api/v1/stacks/${props.stack.id}/ports`, { method: 'POST', body: { port: newPort.value, protocol: newProtocol.value, purpose: newPurpose.value } }))
  if (ok) {
    newPort.value = undefined
    newPurpose.value = ''
    toast.add({ title: t('ports.added'), description: t('stack.applyHint'), color: 'success' })
  }
}
const rename = (p: StackPort, purpose: string) => purpose !== p.purpose
  && call(() => $fetch<Stack>(`/api/v1/stacks/${props.stack.id}/ports/${p.port}`, { method: 'PATCH', body: { protocol: p.protocol, purpose } }))
const setInternal = (key: string, on: boolean) => call(() => $fetch<Stack>(`/api/v1/stacks/${props.stack.id}/internal-ports`, {
  method: 'PUT',
  body: { keys: on ? [...props.stack.internalPorts, key] : props.stack.internalPorts.filter(k => k !== key) }
})).then(ok => ok && toast.add({ title: t('stack.settingsSaved'), description: t('stack.applyHint'), color: 'success' }))
const remove = (p: StackPort) => call(() => $fetch<Stack>(`/api/v1/stacks/${props.stack.id}/ports/${p.port}`, { method: 'DELETE', query: { protocol: p.protocol } }))
</script>

<template>
  <DeckPanel :title="t('ports.title')">
    <p
      v-if="!ports.length && !stack.internalPorts.length"
      class="text-sm text-muted"
    >
      {{ t('ports.empty') }}
    </p>
    <div
      v-for="p in ports"
      :key="`${p.port}/${p.protocol}`"
      class="flex flex-wrap items-center gap-3 py-1"
    >
      <span class="w-28 font-mono text-sm text-highlighted">{{ p.port }}/{{ p.protocol }}</span>
      <template v-if="p.kind === 'extra'">
        <UInput
          :model-value="p.purpose"
          :placeholder="t('ports.purposePlaceholder')"
          :disabled="!canEdit || busy"
          size="sm"
          class="min-w-48 flex-1"
          @change="(e: Event) => rename(p, (e.target as HTMLInputElement).value.trim())"
        />
        <UButton
          v-if="canEdit"
          icon="i-lucide-x"
          size="xs"
          color="neutral"
          variant="ghost"
          :aria-label="t('ports.remove')"
          :disabled="busy"
          @click="remove(p)"
        />
      </template>
      <template v-else>
        <span class="min-w-48 flex-1 text-sm text-muted">
          {{ p.kind === 'var' ? t('ports.fromTemplate', { key: p.key }) : t('ports.fromCompose', { service: p.key }) }}
        </span>
        <USwitch
          v-if="p.kind === 'var' && canToggle"
          :model-value="false"
          :label="t('ports.internal')"
          :disabled="busy"
          @update:model-value="setInternal(p.key, true)"
        />
      </template>
    </div>
    <div
      v-for="key in stack.internalPorts"
      :key="key"
      class="flex flex-wrap items-center gap-3 py-1"
    >
      <span class="w-28 font-mono text-sm text-muted">{{ t('ports.noHostPort') }}</span>
      <span class="min-w-48 flex-1 text-sm text-muted">{{ t('ports.fromTemplate', { key }) }}</span>
      <USwitch
        :model-value="true"
        :label="t('ports.internal')"
        :disabled="!canToggle || busy"
        @update:model-value="setInternal(key, false)"
      />
    </div>

    <div
      v-if="canEdit"
      class="mt-3 flex flex-wrap items-end gap-2"
    >
      <UFormField :label="t('ports.port')">
        <UInputNumber
          v-model="newPort"
          :min="1"
          :max="65535"
          :format-options="{ useGrouping: false }"
          :placeholder="t('ports.anyFree')"
          class="w-36"
        />
      </UFormField>
      <UFormField :label="t('ports.protocol')">
        <USelect
          v-model="newProtocol"
          :items="protocols"
          class="w-24"
        />
      </UFormField>
      <UFormField
        :label="t('ports.purpose')"
        class="min-w-48 flex-1"
      >
        <UInput
          v-model="newPurpose"
          :placeholder="t('ports.purposePlaceholder')"
          class="w-full"
          @keydown.enter="add"
        />
      </UFormField>
      <UButton
        :label="t('ports.add')"
        :loading="busy"
        @click="add"
      />
    </div>
    <p class="mt-3 text-xs text-muted">
      {{ stack.primaryService ? t('ports.hint', { service: stack.primaryService }) : t('ports.hintRaw') }}
    </p>
    <p
      v-if="stack.templateSlug"
      class="mt-1 text-xs text-muted"
    >
      {{ t('ports.internalHint') }}
    </p>
  </DeckPanel>
</template>
