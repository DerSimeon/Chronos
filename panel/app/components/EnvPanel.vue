<script setup lang="ts">
/** Custom plain env per service, written to chronos.override.yml (PUT /stacks/:id/env). */
const props = defineProps<{ stack: Stack }>()
const emit = defineEmits<{ saved: [stack: Stack] }>()
const { t } = useI18n()
const { can } = useScopes()
const toast = useToast()

interface Row { service: string, name: string, value: string }
const toRows = (env: Stack['env']): Row[] => Object.entries(env).flatMap(([service, vars]) => Object.entries(vars).map(([name, value]) => ({ service, name, value })))
const rows = ref<Row[]>(toRows(props.stack.env))
// A live refresh or another panel's save replaces the rows only while they have no unsaved edits.
watch(() => props.stack.env, (env, old) => {
  if (JSON.stringify(rows.value) === JSON.stringify(toRows(old))) rows.value = toRows(env)
})

const defaultService = computed(() => props.stack.primaryService ?? props.stack.services[0] ?? '')
// Stale services (removed from the compose) stay selectable so their rows can be seen and removed.
const services = computed(() => [...new Set([...props.stack.services, ...rows.value.map(r => r.service)])])
const busy = ref(false)

/** Why the rows can't be saved as they are, or null (an empty row is just dropped). */
function rowProblem(): string | null {
  const seen = new Set<string>()
  for (const r of rows.value) {
    const name = r.name.trim()
    if (!name && r.value) return t('env.emptyName')
    if (name && seen.has(`${r.service}/${name}`)) return t('env.duplicate', { name })
    seen.add(`${r.service}/${name}`)
  }
  return null
}

async function save() {
  const problem = rowProblem()
  if (problem) return toast.add({ title: t('stack.saveFailed'), description: problem, color: 'error' })
  const env: Record<string, Record<string, string>> = {}
  for (const r of rows.value) if (r.name.trim()) (env[r.service] ??= {})[r.name.trim()] = r.value
  busy.value = true
  try {
    const updated = await $fetch<Stack>(`/api/v1/stacks/${props.stack.id}/env`, { method: 'PUT', body: { env } })
    rows.value = toRows(updated.env) // trimmed names, dropped empty rows: match what was stored
    emit('saved', updated)
    toast.add({ title: t('stack.settingsSaved'), description: t('stack.applyHint'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DeckPanel :title="t('env.panelTitle')">
    <p
      v-if="!rows.length"
      class="text-sm text-muted"
    >
      {{ t('env.empty') }}
    </p>
    <div
      v-for="(row, i) in rows"
      :key="i"
      class="mb-2 flex flex-wrap items-center gap-2"
    >
      <USelect
        v-if="services.length > 1"
        v-model="row.service"
        :items="services"
        :aria-label="t('env.service')"
        :disabled="!can('stack:edit')"
        class="w-36 font-mono"
      />
      <UInput
        v-model="row.name"
        :placeholder="t('env.name')"
        :aria-label="t('env.name')"
        :disabled="!can('stack:edit')"
        class="w-48 font-mono"
      />
      <UInput
        v-model="row.value"
        :placeholder="t('env.value')"
        :aria-label="t('env.value')"
        :disabled="!can('stack:edit')"
        class="min-w-48 flex-1 font-mono"
      />
      <UBadge
        v-if="!stack.services.includes(row.service)"
        color="neutral"
        variant="subtle"
      >
        {{ t('env.notInCompose') }}
      </UBadge>
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        :aria-label="t('env.remove')"
        :disabled="!can('stack:edit')"
        @click="rows.splice(i, 1)"
      />
    </div>
    <div
      v-if="can('stack:edit')"
      class="mt-3 flex gap-2"
    >
      <UButton
        icon="i-lucide-plus"
        color="neutral"
        variant="outline"
        :disabled="!stack.services.length"
        @click="rows.push({ service: defaultService, name: '', value: '' })"
      >
        {{ t('env.add') }}
      </UButton>
      <UButton
        :loading="busy"
        @click="save"
      >
        {{ t('env.save') }}
      </UButton>
    </div>
    <p class="mt-3 text-xs text-muted">
      {{ t('env.hint') }}
    </p>
  </DeckPanel>
</template>
