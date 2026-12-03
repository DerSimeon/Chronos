<script setup lang="ts">
/** Backups of one stack: create (files / pg), download, pin, restore, delete. Jobs open in the run-output modal via `ran`. */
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
  createdAt: string
}

const toast = useToast()
const { t } = useI18n()
const { can } = useScopes()
const base = `/api/v1/stacks/${props.stackId}/backups`
const { data, refresh } = await useFetch<{ items: Backup[], kinds: Backup['kind'][] }>(base, { default: () => ({ items: [], kinds: [] }) })
// A running backup flips to ok/failed on its own; poll only while one is in flight.
onMounted(() => {
  const timer = setInterval(() => {
    if (data.value.items.some(b => b.status === 'running')) void refresh()
  }, 2000)
  onBeforeUnmount(() => clearInterval(timer))
})

const statusTone: Record<Backup['status'], string> = { ok: 'text-success', running: 'text-warning', failed: 'text-error' }

async function create(kind: Backup['kind']) {
  try {
    emit('ran', await $fetch<JobRun>(base, { method: 'POST', body: { kind } }))
    await refresh()
  } catch (e) {
    toast.add({ title: t('backup.notStarted'), description: errorMessage(e), color: 'error' })
  }
}
async function pin(b: Backup) {
  try {
    await $fetch(`${base}/${b.id}`, { method: 'PATCH', body: { pinned: !b.pinned } })
    await refresh()
  } catch (e) {
    toast.add({ title: t('backup.updateFailed'), description: errorMessage(e), color: 'error' })
  }
}

const restoring = ref<Backup | null>(null)
async function restore() {
  const b = restoring.value!
  try {
    emit('ran', await $fetch<JobRun>(`${base}/${b.id}/restore`, { method: 'POST' }))
    restoring.value = null
  } catch (e) {
    toast.add({ title: t('backup.notStarted'), description: errorMessage(e), color: 'error' })
  }
}
const deleting = ref<Backup | null>(null)
async function remove() {
  const b = deleting.value!
  try {
    await $fetch(`${base}/${b.id}`, { method: 'DELETE' })
    deleting.value = null
    await refresh()
  } catch (e) {
    toast.add({ title: t('stack.deleteFailed'), description: errorMessage(e), color: 'error' })
  }
}

const fileName = (b: Backup) => b.path.split('/').pop()
const menu = (b: Backup) => [
  [
    ...(can('backup:restore') ? [{ label: t('backup.restore'), icon: 'i-lucide-archive-restore', onSelect: () => (restoring.value = b) }] : []),
    ...(can('backup:delete') ? [{ label: b.pinned ? t('backup.unpin') : t('backup.pin'), icon: b.pinned ? 'i-lucide-pin-off' : 'i-lucide-pin', onSelect: () => pin(b) }] : [])
  ],
  ...(can('backup:delete') && !b.pinned ? [[{ label: t('backup.deleteMenu'), icon: 'i-lucide-trash-2', onSelect: () => (deleting.value = b) }]] : [])
].filter(g => g.length)
</script>

<template>
  <div class="space-y-2 pt-2">
    <div
      v-if="can('backup:create')"
      class="flex flex-wrap justify-end gap-2"
    >
      <UButton
        v-for="k in data.kinds"
        :key="k"
        :label="t(`backup.create.${k}`)"
        :icon="k === 'files' ? 'i-lucide-archive' : 'i-lucide-database'"
        size="xs"
        color="neutral"
        variant="outline"
        @click="create(k)"
      />
    </div>

    <div
      v-if="!data.items.length"
      class="rounded-sm border border-dashed border-default p-6 text-center"
    >
      <p class="label-caps text-dimmed">
        {{ t('backup.none') }}
      </p>
      <p class="mt-1 text-sm text-muted">
        {{ t('backup.noneHint') }}
      </p>
    </div>

    <ul
      v-else
      class="divide-y divide-default rounded-sm border border-default"
    >
      <li
        v-for="b in data.items"
        :key="b.id"
        class="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2"
      >
        <UIcon
          :name="b.kind === 'files' ? 'i-lucide-archive' : 'i-lucide-database'"
          class="size-4 shrink-0 text-muted"
        />
        <div class="min-w-0 flex-1 basis-56">
          <p class="truncate font-mono text-sm text-highlighted">
            {{ fileName(b) }}
            <UIcon
              v-if="b.pinned"
              name="i-lucide-pin"
              class="ms-1 size-3 text-muted"
              :title="t('backup.pinned')"
            />
          </p>
          <p class="truncate font-mono text-xs text-dimmed">
            <span
              v-if="b.scheduleId"
              class="label-caps me-1.5"
            >{{ t('stack.sched') }}</span>
            <span :title="b.sha256 ?? undefined">{{ b.sha256 ? `sha256 ${b.sha256.slice(0, 12)}` : '' }}</span>
          </p>
        </div>
        <div class="basis-40 font-mono text-xs">
          <p
            class="text-highlighted"
            :title="formatDate(b.createdAt)"
          >
            {{ timeAgo(b.createdAt) }}
          </p>
          <p>
            <span
              class="label-caps"
              :class="statusTone[b.status]"
            >{{ t(`backup.status.${b.status}`) }}</span>
            <span
              v-if="b.status === 'ok'"
              class="ms-2 text-muted"
            >{{ shortBytes(b.sizeBytes) }}</span>
          </p>
        </div>
        <div class="ms-auto flex items-center gap-1">
          <UButton
            v-if="b.status === 'ok'"
            :href="`${base}/${b.id}`"
            external
            download
            icon="i-lucide-download"
            color="neutral"
            variant="ghost"
            size="xs"
            :aria-label="t('backup.download')"
          />
          <UDropdownMenu
            v-if="b.status === 'ok' && menu(b).length"
            :items="menu(b)"
          >
            <UButton
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              size="xs"
              :aria-label="t('common.more', { name: fileName(b) })"
            />
          </UDropdownMenu>
        </div>
      </li>
    </ul>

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
