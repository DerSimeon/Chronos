<script setup lang="ts">
/** Per-stack CPU / memory limits (chronos.override.yml). Empty = unlimited. Applies on the next Up / Redeploy. */
const props = defineProps<{ stack: Stack }>()
const emit = defineEmits<{ saved: [stack: Stack] }>()
const { t } = useI18n()
const { can } = useScopes()
const toast = useToast()

const cpus = ref<number | undefined>(props.stack.cpuLimit ?? undefined)
const memoryMb = ref<number | undefined>(props.stack.memoryLimitMb ?? undefined)
const saving = ref(false)
const dirty = computed(() => (cpus.value ?? null) !== props.stack.cpuLimit || (memoryMb.value ?? null) !== props.stack.memoryLimitMb)

async function save() {
  saving.value = true
  try {
    const s = await $fetch<Stack>(`/api/v1/stacks/${props.stack.id}/resources`, { method: 'PUT', body: { cpus: cpus.value ?? null, memoryMb: memoryMb.value ?? null } })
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
          :disabled="!can('stack:edit')"
          class="w-36"
        />
      </UFormField>
      <UFormField :label="t('resources.memory')">
        <UInputNumber
          v-model="memoryMb"
          :min="16"
          :step="256"
          :placeholder="t('resources.unlimited')"
          :disabled="!can('stack:edit')"
          class="w-36"
        />
      </UFormField>
      <UButton
        v-if="can('stack:edit')"
        :label="t('common.save')"
        :loading="saving"
        :disabled="!dirty"
        @click="save"
      />
    </div>
    <p class="mt-2 text-xs text-muted">
      {{ stack.primaryService ? t('resources.hintPrimary', { service: stack.primaryService }) : t('resources.hintAll') }}
      {{ stack.templateSlug === 'paper' ? t('resources.hintJava') : '' }}
    </p>
  </DeckPanel>
</template>
