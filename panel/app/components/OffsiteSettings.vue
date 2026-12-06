<script setup lang="ts">
/** Admin card for the one restic S3 repository. Secrets are write-only: empty fields keep the stored value. */
const { t } = useI18n()
const toast = useToast()
const { data, refresh } = await useFetch<{ configured: boolean, repository?: string, accessKeyId?: string, region?: string | null }>('/api/v1/offsite', { key: 'offsite' })
const form = reactive({ repository: '', accessKeyId: '', secretAccessKey: '', password: '', region: '' })
const stored = (d: typeof data.value) => ({ repository: d?.repository ?? '', accessKeyId: d?.accessKeyId ?? '', region: d?.region ?? '' })
// A live refresh replaces the fields only while they have no unsaved edits.
watch(data, (d, old) => {
  const prev = stored(old)
  if (form.repository === prev.repository && form.accessKeyId === prev.accessKeyId && form.region === prev.region) Object.assign(form, stored(d))
}, { immediate: true })
const busy = ref<'save' | 'test' | 'remove' | null>(null)
const removeOpen = ref(false)

async function call(kind: NonNullable<typeof busy.value>, fn: () => Promise<unknown>) {
  busy.value = kind
  try {
    await fn()
  } catch (e) {
    toast.add({ title: t('offsite.failed'), description: errorMessage(e), color: 'error' })
  } finally {
    busy.value = null
  }
}
const save = () => call('save', async () => {
  await $fetch('/api/v1/offsite', { method: 'PUT', body: { repository: form.repository, accessKeyId: form.accessKeyId, region: form.region, secretAccessKey: form.secretAccessKey || undefined, password: form.password || undefined } })
  form.secretAccessKey = ''
  form.password = ''
  await refresh()
  toast.add({ title: t('offsite.saved'), color: 'success' })
})
const test = () => call('test', async () => {
  const r = await $fetch<{ state: string }>('/api/v1/offsite/test', { method: 'POST' })
  toast.add({ title: t('offsite.tested', { state: r.state }), color: 'success' })
})
const remove = () => call('remove', async () => {
  await $fetch('/api/v1/offsite', { method: 'DELETE' })
  removeOpen.value = false
  await refresh()
})
const keep = computed(() => (data.value?.configured ? t('offsite.keep') : undefined))
</script>

<template>
  <DeckPanel :title="t('offsite.title')">
    <template #actions>
      <span
        class="text-xs"
        :class="data?.configured ? 'text-success' : 'text-muted'"
      >{{ data?.configured ? data.repository : t('offsite.notSet') }}</span>
    </template>
    <form
      class="grid gap-4 sm:grid-cols-2"
      @submit.prevent="save"
    >
      <p class="text-[13px] text-muted sm:col-span-2">
        {{ t('offsite.hint') }}
      </p>
      <UFormField
        :label="t('offsite.repository')"
        :help="t('offsite.repositoryHelp')"
        required
        class="sm:col-span-2"
      >
        <UInput
          v-model="form.repository"
          class="w-full font-mono"
          autocomplete="off"
        />
      </UFormField>
      <UFormField
        :label="t('offsite.accessKey')"
        required
      >
        <UInput
          v-model="form.accessKeyId"
          class="w-full font-mono"
          autocomplete="off"
        />
      </UFormField>
      <UFormField
        :label="t('offsite.secretKey')"
        :required="!data?.configured"
        :help="keep"
      >
        <UInput
          v-model="form.secretAccessKey"
          type="password"
          class="w-full"
          autocomplete="new-password"
        />
      </UFormField>
      <UFormField
        :label="t('offsite.password')"
        :required="!data?.configured"
        :help="keep ?? t('offsite.passwordHelp')"
      >
        <UInput
          v-model="form.password"
          type="password"
          class="w-full"
          autocomplete="new-password"
        />
      </UFormField>
      <UFormField :label="t('offsite.region')">
        <UInput
          v-model="form.region"
          class="w-full font-mono"
          placeholder="us-east-1"
          autocomplete="off"
        />
      </UFormField>
      <div class="flex flex-wrap gap-2 sm:col-span-2">
        <UButton
          type="submit"
          :label="t('offsite.save')"
          :loading="busy === 'save'"
        />
        <UButton
          v-if="data?.configured"
          :label="t('offsite.test')"
          color="neutral"
          variant="outline"
          :loading="busy === 'test'"
          @click="test"
        />
        <UButton
          v-if="data?.configured"
          :label="t('offsite.remove')"
          color="neutral"
          variant="outline"
          class="ms-auto"
          @click="removeOpen = true"
        />
      </div>
    </form>
    <UModal
      v-model:open="removeOpen"
      :title="t('offsite.removeTitle')"
      :description="t('offsite.removeHint')"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="t('common.cancel')"
            color="neutral"
            variant="ghost"
            @click="removeOpen = false"
          />
          <UButton
            :label="t('offsite.remove')"
            color="error"
            :loading="busy === 'remove'"
            @click="remove"
          />
        </div>
      </template>
    </UModal>
  </DeckPanel>
</template>
