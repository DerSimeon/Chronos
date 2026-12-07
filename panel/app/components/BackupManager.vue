<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

/** Backups of one stack: create (files / pg, optionally off-site), download, pin, send off-site, restore, delete. Jobs open in the run-output modal via `ran`. */
const props = defineProps<{ stackId: string }>()
const emit = defineEmits<{ ran: [run: JobRun] }>()

interface Backup {
  id: string
  kind: 'files' | 'pg'
  path: string
  sizeBytes: number
  sha256: string | null
  pinned: boolean
  status: 'running' | 'ok' | 'failed'
  scheduleId: string | null
  offsiteSnapshot: string | null
  offsiteAt: string | null
  createdAt: string
}

const toast = useToast()
const { t } = useI18n()
const { can } = useScopes()
const base = computed(() => `/api/v1/stacks/${props.stackId}/backups`)
const { data, refresh } = await useFetch<{ items: Backup[], kinds: Backup['kind'][], offsite: boolean }>(base, { default: () => ({ items: [], kinds: [], offsite: false }) })
// A running backup flips to ok/failed on its own; poll only while one is in flight.
onMounted(() => {
  const timer = setInterval(() => {
    if (data.value.items.some(b => b.status === 'running')) void refresh()
  }, 2000)
  onBeforeUnmount(() => clearInterval(timer))
})

const statusTone: Record<Backup['status'], string> = { ok: 'text-success', running: 'text-warning', failed: 'text-error' }
const offsite = ref(false)

async function job(url: string, body?: object) {
  try {
    emit('ran', await $fetch<JobRun>(url, { method: 'POST', body }))
    await refresh()
    return true
  } catch (e) {
    toast.add({ title: t('backup.notStarted'), description: errorMessage(e), color: 'error' })
    return false
  }
}
const create = (kind: Backup['kind']) => job(base.value, { kind, offsite: offsite.value })
async function pin(b: Backup) {
  try {
    await $fetch(`${base.value}/${b.id}`, { method: 'PATCH', body: { pinned: !b.pinned } })
    await refresh()
  } catch (e) {
    toast.add({ title: t('backup.updateFailed'), description: errorMessage(e), color: 'error' })
  }
}

const restoring = ref<Backup | null>(null)
async function restore() {
  if (await job(`${base.value}/${restoring.value!.id}/restore`)) restoring.value = null
}
const deleting = ref<Backup | null>(null)
async function remove() {
  try {
    await $fetch(`${base.value}/${deleting.value!.id}`, { method: 'DELETE' })
    deleting.value = null
    await refresh()
  } catch (e) {
    toast.add({ title: t('stack.deleteFailed'), description: errorMessage(e), color: 'error' })
  }
}

const fileName = (b: Backup) => b.path.split('/').pop()
const menu = (b: Backup) => [
  [
    ...(can('backup:create') && data.value.offsite && !b.offsiteSnapshot ? [{ label: t('backup.sendOffsite'), icon: 'i-lucide-cloud-upload', onSelect: () => job(`${base.value}/${b.id}/offsite`) }] : []),
    ...(can('backup:delete') ? [{ label: b.pinned ? t('backup.unpin') : t('backup.pin'), icon: b.pinned ? 'i-lucide-pin-off' : 'i-lucide-pin', onSelect: () => pin(b) }] : [])
  ],
  ...(can('backup:delete') && !b.pinned ? [[{ label: t('backup.deleteMenu'), icon: 'i-lucide-trash-2', onSelect: () => (deleting.value = b) }]] : [])
].filter(g => g.length)

const columns = computed<TableColumn<Backup>[]>(() => [
  { id: 'taken', header: t('backup.colTaken') },
  { id: 'contents', header: t('backup.colContents') },
  { id: 'size', header: t('backup.colSize') },
  { id: 'status', header: t('backup.colStatus') },
  { id: 'actions', header: () => h('span', { class: 'sr-only' }, t('stacks.colActions')) }
])
</script>

<template>
  <div class="flex flex-col gap-3 pt-3">
    <div
      v-if="can('backup:create')"
      class="flex flex-wrap items-center justify-end gap-3"
    >
      <UCheckbox
        v-if="data.offsite"
        v-model="offsite"
        :label="t('backup.alsoOffsite')"
      />
      <UButton
        v-for="k in data.kinds"
        :key="k"
        :label="t(`backup.create.${k}`)"
        :icon="k === 'files' ? 'i-lucide-archive' : 'i-lucide-database'"
        @click="create(k)"
      />
    </div>

    <div
      v-if="!data.items.length"
      class="card p-6 text-center"
    >
      <p class="font-semibold text-highlighted">
        {{ t('backup.none') }}
      </p>
      <p class="mt-1 text-[13px] text-muted">
        {{ t('backup.noneHint') }}
      </p>
    </div>

    <UTable
      v-else
      :data="data.items"
      :columns="columns"
      class="overflow-x-auto"
      :ui="{ base: 'w-full min-w-[620px]' }"
    >
      <template #taken-cell="{ row: { original: b } }">
        <span
          class="font-mono text-highlighted"
          :title="formatDate(b.createdAt)"
        >{{ timeAgo(b.createdAt) }}</span>
        <span class="ms-2 text-xs text-muted">{{ t(`backup.trigger.${b.scheduleId ? 'schedule' : 'manual'}`) }}</span>
      </template>
      <template #contents-cell="{ row: { original: b } }">
        <span class="flex items-center gap-1.5">
          {{ t(`backup.contents.${b.kind}`) }}
          <UIcon
            v-if="b.pinned"
            name="i-lucide-pin"
            class="size-3.5 text-muted"
            :aria-label="t('backup.pinned')"
          />
        </span>
        <span
          class="block truncate font-mono text-xs text-dimmed"
          :title="b.sha256 ?? undefined"
        >{{ fileName(b) }}</span>
      </template>
      <template #size-cell="{ row: { original: b } }">
        <span class="font-mono text-toned">{{ b.status === 'ok' ? shortBytes(b.sizeBytes) : '—' }}</span>
      </template>
      <template #status-cell="{ row: { original: b } }">
        <span :class="statusTone[b.status]">{{ t(`backup.status.${b.status}`) }}</span>
        <span
          v-if="b.offsiteSnapshot"
          class="ms-2 inline-flex items-center gap-1 text-xs text-primary"
          :title="b.offsiteAt ? t('backup.offsiteAt', { when: formatDate(b.offsiteAt) }) : undefined"
        ><UIcon
          name="i-lucide-cloud"
          class="size-3.5"
        />{{ t('backup.offsiteShort') }}</span>
      </template>
      <template #actions-cell="{ row: { original: b } }">
        <div
          v-if="b.status === 'ok'"
          class="flex justify-end gap-1.5"
        >
          <UButton
            v-if="b.kind !== 'pg' || can('database:read')"
            :href="`${base}/${b.id}`"
            external
            download
            :label="t('backup.download')"
            color="neutral"
            variant="outline"
            size="xs"
          />
          <UButton
            v-if="can('backup:restore')"
            :label="t('backup.restore')"
            color="neutral"
            variant="outline"
            size="xs"
            @click="restoring = b"
          />
          <UDropdownMenu
            v-if="menu(b).length"
            :items="menu(b)"
            :content="{ align: 'end' }"
          >
            <UButton
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="outline"
              size="xs"
              :aria-label="t('common.more', { name: fileName(b) })"
            />
          </UDropdownMenu>
        </div>
      </template>
    </UTable>

    <UModal
      :open="!!restoring"
      :title="t('backup.restoreTitle', { name: restoring ? fileName(restoring) : '' })"
      :description="restoring?.kind === 'pg' ? t('backup.restorePgHint') : t('backup.restoreFilesHint')"
      @update:open="(v) => { if (!v) restoring = null }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="t('common.cancel')"
            color="neutral"
            variant="ghost"
            @click="restoring = null"
          />
          <UButton
            :label="t('backup.restore')"
            color="error"
            @click="restore"
          />
        </div>
      </template>
    </UModal>

    <UModal
      :open="!!deleting"
      :title="t('backup.deleteTitle', { name: deleting ? fileName(deleting) : '' })"
      @update:open="(v) => { if (!v) deleting = null }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="t('common.cancel')"
            color="neutral"
            variant="ghost"
            @click="deleting = null"
          />
          <UButton
            :label="t('common.delete')"
            color="error"
            @click="remove"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
