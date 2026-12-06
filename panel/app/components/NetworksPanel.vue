<script setup lang="ts">
/** Shared networks this stack joins, and the names other stacks on them reach it by. */
const props = defineProps<{ stack: Stack }>()
const emit = defineEmits<{ saved: [stack: Stack] }>()
const { t } = useI18n()
const { can } = useScopes()
const toast = useToast()

const { data } = useFetch<Network[]>('/api/v1/networks', { key: 'networks', default: () => [] })
const canEdit = computed(() => can('stack:edit') && can('network:write'))
const items = computed(() => data.value.map(n => n.name))
const busy = ref(false)

async function save(networks: string[]) {
  busy.value = true
  try {
    emit('saved', await $fetch<Stack>(`/api/v1/stacks/${props.stack.id}/networks`, { method: 'PUT', body: { networks } }))
    toast.add({ title: t('stack.settingsSaved'), description: t('stack.applyHint'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DeckPanel :title="t('networks.panelTitle')">
    <USelectMenu
      :model-value="stack.networks"
      :items="items"
      multiple
      :placeholder="t('networks.none')"
      :disabled="!canEdit || busy"
      class="w-full max-w-md font-mono"
      @update:model-value="save"
    />
    <p
      v-if="!items.length"
      class="mt-2 text-sm text-muted"
    >
      {{ t('networks.noneYet') }}
      <ULink
        to="/networks"
        class="text-primary"
      >
        {{ t('networks.title') }}
      </ULink>
    </p>
    <p
      v-if="stack.networks.length"
      class="mt-3 text-xs text-muted"
    >
      {{ t('networks.reachAs') }}
      <code class="font-mono text-highlighted">{{ stack.slug }}</code>
      <template v-if="stack.primaryService">
        ({{ stack.primaryService }})
      </template>
    </p>
    <p class="mt-1 text-xs text-muted">
      {{ t('networks.panelHint', { example: `${stack.slug}-<service>` }) }}
    </p>
  </DeckPanel>
</template>
