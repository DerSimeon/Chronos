<script setup lang="ts">
/** Share this stack's secret variables with other stacks; list the files whose ${secret:...} references get filled in. */
const props = defineProps<{ stack: Stack }>()
const { t } = useI18n()
const { can } = useScopes()
const toast = useToast()
const { rows } = useFleet()

const { data, refresh } = useFetch<StackSecrets>(`/api/v1/stacks/${props.stack.id}/secrets`, { key: `secrets-${props.stack.id}` })
const canEdit = computed(() => can('stack:secrets'))
const targets = computed(() => rows.value.filter(r => r.stack.id !== props.stack.id).map(r => ({ label: r.stack.name, value: r.stack.id })))

async function share(key: string, stackIds: string[]) {
  try {
    await $fetch(`/api/v1/stacks/${props.stack.id}/secrets/shares`, { method: 'PUT', body: { key, stackIds } })
    await refresh()
  } catch (e) {
    toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  }
}

const files = ref<{ path: string, writable: boolean }[]>([])
// A live refresh replaces the list only while it has no unsaved edits.
watch(() => data.value?.files, (f, old) => {
  if (JSON.stringify(files.value) === JSON.stringify(old ?? [])) files.value = (f ?? []).map(x => ({ ...x }))
}, { immediate: true })
const newPath = ref('')
const filesDirty = computed(() => JSON.stringify(files.value) !== JSON.stringify(data.value?.files ?? []))
function addFile() {
  const p = newPath.value.trim().replace(/^\/+/, '')
  if (p && !files.value.some(f => f.path === p)) files.value.push({ path: p, writable: false })
  newPath.value = ''
}
async function saveFiles() {
  try {
    await $fetch(`/api/v1/stacks/${props.stack.id}/secrets/files`, { method: 'PUT', body: { files: files.value } })
    await refresh()
    toast.add({ title: t('stack.settingsSaved'), description: t('secrets.applyHint'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  }
}

const env = ref<{ name: string, ref: string }[]>([])
watch(() => data.value?.env, (e, old) => {
  if (JSON.stringify(env.value) === JSON.stringify(old ?? [])) env.value = (e ?? []).map(x => ({ ...x }))
}, { immediate: true })
const envDirty = computed(() => JSON.stringify(env.value) !== JSON.stringify(data.value?.env ?? []))
/** Secrets this stack may use: its own secret vars and those shared with it; a database login's URL also as `#password`. */
const refItems = computed(() => [
  ...(data.value?.own ?? []).map(s => `${data.value!.slug}/${s.key}`),
  ...(data.value?.shared ?? []).map(s => `${s.slug}/${s.key}`)
].flatMap(r => /\/CHRONOS_DB_[A-Z0-9_]+_URL$/.test(r) ? [r, `${r}#password`] : [r]))
async function saveEnv() {
  try {
    await $fetch(`/api/v1/stacks/${props.stack.id}/secrets/env`, { method: 'PUT', body: { env: env.value.filter(e => e.name.trim()).map(e => ({ name: e.name.trim(), ref: e.ref })) } })
    await refresh()
    toast.add({ title: t('stack.settingsSaved'), description: t('secrets.envApplyHint'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  }
}

/** Template stacks: secrets beyond the template's variables. An empty value keeps the stored one. */
const custom = ref<{ key: string, value: string, stored: boolean }[]>([])
const customKeys = () => custom.value.map(c => c.key)
function resetCustom(keys: string[] | null | undefined) {
  custom.value = (keys ?? []).map(key => ({ key, value: '', stored: true }))
}
watch(() => data.value?.custom, (c, old) => {
  if (!custom.value.some(x => x.value) && JSON.stringify(customKeys()) === JSON.stringify(old ?? [])) resetCustom(c)
}, { immediate: true })
const customDirty = computed(() => custom.value.some(c => c.value) || JSON.stringify(customKeys()) !== JSON.stringify(data.value?.custom ?? []))
const customValid = computed(() => custom.value.every(c => /^[A-Za-z_][A-Za-z0-9_]*$/.test(c.key.trim()) && (c.stored || c.value)))
async function saveCustom() {
  try {
    await $fetch(`/api/v1/stacks/${props.stack.id}/secrets/custom`, { method: 'PUT', body: { secrets: custom.value.map(c => ({ key: c.key.trim(), value: c.value || undefined })) } })
    await refresh()
    resetCustom(data.value?.custom)
    toast.add({ title: t('stack.settingsSaved'), description: t('secrets.envApplyHint'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  }
}

async function copy(text: string) {
  await navigator.clipboard.writeText(text)
  toast.add({ title: t('secrets.copied'), color: 'success' })
}
</script>

<template>
  <DeckPanel :title="t('secrets.title')">
    <template v-if="data">
      <p
        v-if="!data.configured && data.files.length"
        class="mb-3 rounded-[10px] border border-[#5C4716] bg-[#2A2110] px-3.5 py-2.5 text-[13px] text-[#F0CF7A]"
      >
        {{ t('secrets.notConfigured') }}
      </p>

      <template v-if="data.custom">
        <p class="label-caps mb-2">
          {{ t('secrets.customTitle') }}
        </p>
        <div
          v-for="(c, i) in custom"
          :key="i"
          class="flex flex-wrap items-center gap-2 py-1"
        >
          <UInput
            v-model="c.key"
            placeholder="OPENAI_API_KEY"
            class="min-w-56 flex-1 font-mono"
            :disabled="!canEdit || c.stored"
          />
          <UInput
            v-model="c.value"
            type="password"
            autocomplete="new-password"
            :placeholder="c.stored ? t('secrets.customKeep') : t('secrets.customValue')"
            class="min-w-64 flex-1"
            :disabled="!canEdit"
          />
          <UButton
            v-if="canEdit"
            icon="i-lucide-x"
            size="xs"
            color="neutral"
            variant="ghost"
            :aria-label="t('secrets.removeCustom')"
            @click="custom.splice(i, 1)"
          />
        </div>
        <div
          v-if="canEdit"
          class="mt-2 flex flex-wrap items-center gap-2"
        >
          <UButton
            :label="t('secrets.addCustom')"
            color="neutral"
            variant="outline"
            @click="custom.push({ key: '', value: '', stored: false })"
          />
          <UButton
            :label="t('common.save')"
            :disabled="!customDirty || !customValid"
            @click="saveCustom"
          />
        </div>
        <p class="mt-3 mb-5 text-xs text-muted">
          {{ t('secrets.customHint') }}
        </p>
      </template>

      <p class="label-caps mb-2">
        {{ t('secrets.ownTitle', { stack: data.slug }) }}
      </p>
      <p
        v-if="!data.own.length"
        class="text-sm text-muted"
      >
        {{ t('secrets.ownEmpty', { stack: data.slug }) }}
      </p>
      <div
        v-for="s in data.own"
        :key="s.key"
        class="flex flex-wrap items-center gap-3 py-1.5"
      >
        <span class="w-56 truncate font-mono text-sm">{{ s.key }}</span>
        <USelectMenu
          :model-value="s.sharedWith.map(x => x.id)"
          :items="targets"
          value-key="value"
          multiple
          :placeholder="t('secrets.notShared')"
          :disabled="!canEdit"
          class="min-w-64 flex-1"
          @update:model-value="(ids: string[]) => share(s.key, ids)"
        />
      </div>

      <p class="label-caps mt-5 mb-2">
        {{ t('secrets.sharedTitle', { stack: data.slug }) }}
      </p>
      <p
        v-if="!data.shared.length"
        class="text-sm text-muted"
      >
        {{ t('secrets.sharedEmpty', { stack: data.slug }) }}
      </p>
      <div
        v-for="s in data.shared"
        :key="`${s.slug}/${s.key}`"
        class="flex items-center gap-2 py-1"
      >
        <code class="font-mono text-sm">{{ secretRef(s.slug, s.key) }}</code>
        <span class="text-xs text-muted">{{ s.name }}</span>
        <UButton
          icon="i-lucide-copy"
          size="xs"
          color="neutral"
          variant="ghost"
          :aria-label="t('secrets.copy')"
          @click="copy(secretRef(s.slug, s.key))"
        />
      </div>

      <p class="label-caps mt-5 mb-2">
        {{ t('secrets.filesTitle') }}
      </p>
      <div
        v-for="(f, i) in files"
        :key="f.path"
        class="flex flex-wrap items-center gap-3 py-1"
      >
        <span class="min-w-0 flex-1 truncate font-mono text-sm">{{ f.path }}</span>
        <USwitch
          v-model="f.writable"
          :label="t('secrets.writable')"
          :disabled="!canEdit"
        />
        <UButton
          v-if="canEdit"
          icon="i-lucide-x"
          size="xs"
          color="neutral"
          variant="ghost"
          :aria-label="t('secrets.removeFile')"
          @click="files.splice(i, 1)"
        />
      </div>
      <div
        v-if="canEdit"
        class="mt-2 flex flex-wrap items-center gap-2"
      >
        <UInput
          v-model="newPath"
          placeholder="data/server.properties"
          class="min-w-64 flex-1 font-mono"
          @keydown.enter="addFile"
        />
        <UButton
          :label="t('secrets.addFile')"
          color="neutral"
          variant="outline"
          :disabled="!newPath.trim()"
          @click="addFile"
        />
        <UButton
          :label="t('common.save')"
          :disabled="!filesDirty"
          @click="saveFiles"
        />
      </div>
      <p class="mt-3 text-xs text-muted">
        {{ t('secrets.how', { example: secretRef(data.slug, 'NAME') }) }}
      </p>
      <p class="mt-1 text-xs text-muted">
        {{ t('secrets.writableHint') }}
      </p>

      <p class="label-caps mt-5 mb-2">
        {{ t('secrets.envTitle') }}
      </p>
      <div
        v-for="(e, i) in env"
        :key="i"
        class="flex flex-wrap items-center gap-2 py-1"
      >
        <UInput
          v-model="e.name"
          placeholder="PAPER_VELOCITY_SECRET"
          class="min-w-56 flex-1 font-mono"
          :disabled="!canEdit"
        />
        <USelectMenu
          v-model="e.ref"
          :items="refItems"
          :placeholder="t('secrets.envRef')"
          :disabled="!canEdit"
          class="min-w-64 flex-1 font-mono"
        />
        <UButton
          v-if="canEdit"
          icon="i-lucide-x"
          size="xs"
          color="neutral"
          variant="ghost"
          :aria-label="t('secrets.removeEnv')"
          @click="env.splice(i, 1)"
        />
      </div>
      <div
        v-if="canEdit"
        class="mt-2 flex flex-wrap items-center gap-2"
      >
        <UButton
          :label="t('secrets.addEnv')"
          color="neutral"
          variant="outline"
          :disabled="!refItems.length"
          @click="env.push({ name: '', ref: refItems[0] ?? '' })"
        />
        <UButton
          :label="t('common.save')"
          :disabled="!envDirty || env.some(e => !e.name.trim() || !e.ref)"
          @click="saveEnv"
        />
      </div>
      <p class="mt-3 text-xs text-muted">
        {{ t('secrets.envHint') }}
      </p>
    </template>
  </DeckPanel>
</template>
