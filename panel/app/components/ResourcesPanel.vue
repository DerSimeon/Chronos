<script setup lang="ts">
/** Per-stack limits + container options (chronos.override.yml). Empty = unlimited / default. Applies on the next Up / Redeploy. */
const props = defineProps<{ stack: Stack }>()
const emit = defineEmits<{ saved: [stack: Stack] }>()
const { t } = useI18n()
const { can } = useScopes()
const toast = useToast()

const cpus = ref<number | undefined>(props.stack.cpuLimit ?? undefined)
const memoryMb = ref<number | undefined>(props.stack.memoryLimitMb ?? undefined)
const opts = reactive<ResourceOptions>({ ...props.stack.resourceOptions })
const saving = ref(false)
const editable = computed(() => can('stack:edit'))
const showJvm = computed(() => props.stack.templateSlug === 'paper' || !!props.stack.resourceOptions.jvmOpts)

const restartItems = computed(() => [
  { label: t('resources.fromCompose'), value: 'default' },
  ...(['no', 'always', 'on-failure', 'unless-stopped'] as const).map(v => ({ label: v, value: v }))
])
const restart = computed({
  get: () => opts.restart ?? 'default',
  set: (v: string) => { opts.restart = v === 'default' ? undefined : v as ResourceOptions['restart'] }
})

/** Options without empty fields (cleared inputs give undefined / null / ''). */
function cleaned(): ResourceOptions {
  return Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false)) as ResourceOptions
}
const sameOpts = (a: ResourceOptions, b: ResourceOptions) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())
const dirty = computed(() => (cpus.value ?? null) !== props.stack.cpuLimit || (memoryMb.value ?? null) !== props.stack.memoryLimitMb || !sameOpts(cleaned(), props.stack.resourceOptions))

async function save() {
  saving.value = true
  try {
    const s = await $fetch<Stack>(`/api/v1/stacks/${props.stack.id}/resources`, { method: 'PUT', body: { cpus: cpus.value ?? null, memoryMb: memoryMb.value ?? null, options: cleaned() } })
    emit('saved', s)
    toast.add({ title: t('stack.settingsSaved'), description: t('stack.applyHint'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <DeckPanel :title="t('resources.title')">
    <div class="flex flex-wrap items-end gap-4">
      <UFormField :label="t('resources.cpus')">
        <UInputNumber
          v-model="cpus"
          :min="0.05"
          :step="0.25"
          :format-options="{ maximumFractionDigits: 2 }"
          :placeholder="t('resources.unlimited')"
          :disabled="!editable"
          class="w-36"
        />
      </UFormField>
      <UFormField :label="t('resources.memory')">
        <UInputNumber
          v-model="memoryMb"
          :min="16"
          :step="256"
          :placeholder="t('resources.unlimited')"
          :disabled="!editable"
          class="w-36"
        />
      </UFormField>
    </div>
    <p class="mt-2 text-xs text-muted">
      {{ stack.primaryService ? t('resources.hintPrimary', { service: stack.primaryService }) : t('resources.hintAll') }}
      {{ stack.templateSlug === 'paper' ? t('resources.hintJava') : '' }}
    </p>

    <p class="label-caps mt-5 mb-2">
      {{ t('resources.memoryGroup') }}
    </p>
    <div class="flex flex-wrap items-end gap-4">
      <UFormField
        :label="t('resources.reservation')"
        :hint="t('resources.mib')"
      >
        <UInputNumber
          v-model="opts.memoryReservationMb"
          :min="16"
          :step="256"
          :placeholder="t('resources.none')"
          :disabled="!editable"
          class="w-36"
        />
      </UFormField>
      <UFormField
        :label="t('resources.swap')"
        :hint="t('resources.mib')"
      >
        <UInputNumber
          v-model="opts.swapMb"
          :min="0"
          :step="256"
          :placeholder="t('resources.default')"
          :disabled="!editable || memoryMb === undefined"
          class="w-36"
        />
      </UFormField>
      <USwitch
        v-model="opts.oomKillDisable"
        :label="t('resources.oomKillDisable')"
        :disabled="!editable || memoryMb === undefined"
        class="pb-2"
      />
    </div>
    <p class="mt-2 text-xs text-muted">
      {{ t('resources.memoryHint') }}
    </p>

    <p class="label-caps mt-5 mb-2">
      {{ t('resources.processGroup') }}
    </p>
    <div class="flex flex-wrap items-end gap-4">
      <UFormField :label="t('resources.cpuShares')">
        <UInputNumber
          v-model="opts.cpuShares"
          :min="2"
          :max="262144"
          :step="256"
          placeholder="1024"
          :disabled="!editable"
          class="w-36"
        />
      </UFormField>
      <UFormField :label="t('resources.restart')">
        <USelect
          v-model="restart"
          :items="restartItems"
          :disabled="!editable"
          class="w-44 font-mono"
        />
      </UFormField>
      <UFormField :label="t('resources.stopSignal')">
        <UInput
          v-model="opts.stopSignal"
          placeholder="SIGTERM"
          :disabled="!editable"
          class="w-32 font-mono"
        />
      </UFormField>
      <UFormField
        :label="t('resources.stopGrace')"
        :hint="t('resources.seconds')"
      >
        <UInputNumber
          v-model="opts.stopGraceSeconds"
          :min="0"
          :max="3600"
          placeholder="10"
          :disabled="!editable"
          class="w-32"
        />
      </UFormField>
    </div>

    <p class="label-caps mt-5 mb-2">
      {{ t('resources.logGroup') }}
    </p>
    <div class="flex flex-wrap items-end gap-4">
      <UFormField
        :label="t('resources.logMaxSize')"
        :hint="t('resources.mib')"
      >
        <UInputNumber
          v-model="opts.logMaxSizeMb"
          :min="1"
          :max="10240"
          :placeholder="t('resources.unlimited')"
          :disabled="!editable"
          class="w-36"
        />
      </UFormField>
      <UFormField :label="t('resources.logMaxFiles')">
        <UInputNumber
          v-model="opts.logMaxFiles"
          :min="1"
          :max="100"
          placeholder="1"
          :disabled="!editable"
          class="w-32"
        />
      </UFormField>
    </div>

    <template v-if="showJvm">
      <p class="label-caps mt-5 mb-2">
        {{ t('resources.jvmGroup') }}
      </p>
      <UFormField
        :label="t('resources.jvmOpts')"
        :help="t('resources.jvmHint')"
      >
        <UInput
          v-model="opts.jvmOpts"
          placeholder="-XX:+UseG1GC"
          :disabled="!editable"
          class="w-full font-mono"
        />
      </UFormField>
    </template>

    <div
      v-if="editable"
      class="mt-5 flex justify-end"
    >
      <UButton
        :label="t('common.save')"
        :loading="saving"
        :disabled="!dirty"
        @click="save"
      />
    </div>
  </DeckPanel>
</template>
