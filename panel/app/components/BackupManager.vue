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
  offsiteOnly: boolean
  restart: boolean
  createdAt: string
}

const toast = useToast()
const { t } = useI18n()
const { can } = useScopes()
const base = computed(() => `/api/v1/stacks/${props.stackId}/backups`)
interface Policy {
  limits: { files?: number | null, pg?: number | null }
  rule: 'delete_oldest' | 'stop'
  countPinned: boolean
  filter: { mode: 'exclude' | 'include', paths: string[] }
  restart?: { minHours: number, offsite: boolean, pgStackId?: string | null } | null
  offsiteDays?: number | null
}
const { data, refresh } = await useFetch<{ items: Backup[], kinds: Backup['kind'][], policy?: Policy, offsite: boolean }>(base, { default: () => ({ items: [], kinds: [], offsite: false }) })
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
// pg: the backup's own database names (not the live cluster's: the one to bring back may be gone).
// null: only the off-site copy is left, so the name is typed; undefined: loading or failed (restore all only).
const ALL = 'all'
const restoreTarget = ref(ALL)
const restoreName = ref('')
const restoreDbs = ref<string[] | null | undefined>()
watch(restoring, async (b) => {
  restoreTarget.value = ALL
  restoreName.value = ''
  restoreDbs.value = undefined
  if (b?.kind !== 'pg') return
  try {
    restoreDbs.value = (await $fetch<{ databases: string[] | null }>(`${base.value}/${b.id}/databases`)).databases
  } catch {
    // Names stay unknown; restoring everything is still offered, and the job reports a broken archive.
  }
})
const restoreOne = computed(() => restoreTarget.value.startsWith('db:') ? restoreTarget.value.slice(3) : restoreName.value.trim() || undefined)
async function restore() {
  const database = restoreOne.value
  if (await job(`${base.value}/${restoring.value!.id}/restore`, database ? { database } : undefined)) restoring.value = null
}
const NO_STACK = 'none'
// Limits, files filter, restart backups and off-site retention (PUT backup-policy). Paths are one per line in the form.
const settingsOpen = ref(false)
const settings = reactive({ files: null as number | null, pg: null as number | null, rule: 'delete_oldest' as Policy['rule'], countPinned: false, mode: 'exclude' as Policy['filter']['mode'], paths: '', restart: false, minHours: 0 as number | null, restartOffsite: false, pgStackId: NO_STACK, offsiteDays: null as number | null })
// Stacks whose template has a database, for the dump made along with a restart backup.
const pgStacks = ref<{ label: string, value: string }[]>([])
async function loadPgStacks(current?: string | null) {
  const [stacks, templates] = await Promise.all([
    $fetch<Stack[]>('/api/v1/stacks'),
    $fetch<(Template & { backup?: { pg?: object } })[]>('/api/v1/templates')
  ]).catch(() => [[], []])
  const pg = new Set(templates.filter(x => x.backup?.pg).map(x => x.slug))
  const items = stacks.filter(s => s.id !== props.stackId && s.templateSlug && pg.has(s.templateSlug)).map(s => ({ label: s.name, value: s.id }))
  // Set by someone with access to that stack: keep it selectable, or saving would fail or drop it.
  if (current && !items.some(i => i.value === current)) items.push({ label: current, value: current })
  pgStacks.value = [{ label: t('backup.restartNoDb'), value: NO_STACK }, ...items]
}
function openSettings() {
  const p = data.value.policy
  Object.assign(settings, { files: p?.limits.files ?? null, pg: p?.limits.pg ?? null, rule: p?.rule ?? 'delete_oldest', countPinned: p?.countPinned ?? false, mode: p?.filter.mode ?? 'exclude', paths: (p?.filter.paths ?? []).join('\n'), restart: !!p?.restart, minHours: p?.restart?.minHours ?? 0, restartOffsite: p?.restart?.offsite ?? false, pgStackId: p?.restart?.pgStackId ?? NO_STACK, offsiteDays: p?.offsiteDays ?? null })
  void loadPgStacks(p?.restart?.pgStackId)
  settingsOpen.value = true
}
async function saveSettings() {
  try {
    await $fetch(`/api/v1/stacks/${props.stackId}/backup-policy`, {
      method: 'PUT',
      body: {
        limits: { files: settings.files, pg: settings.pg },
        rule: settings.rule,
        countPinned: settings.countPinned,
        filter: { mode: settings.mode, paths: settings.paths.split('\n').map(s => s.trim()).filter(Boolean) },
        restart: settings.restart ? { minHours: settings.minHours ?? 0, offsite: settings.restartOffsite, pgStackId: settings.pgStackId === NO_STACK ? null : settings.pgStackId } : null,
        offsiteDays: settings.offsiteDays
      }
    })
    settingsOpen.value = false
    await refresh()
  } catch (e) {
    toast.add({ title: t('backup.settingsFailed'), description: errorMessage(e), color: 'error' })
  }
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
      v-if="can('backup:create') || can('backup:delete')"
      class="flex flex-wrap items-center justify-end gap-3"
    >
      <UButton
        v-if="can('backup:delete')"
        :label="t('backup.settings')"
        icon="i-lucide-sliders-horizontal"
        color="neutral"
        variant="outline"
        @click="openSettings"
      />
      <template v-if="can('backup:create')">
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
      </template>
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
        <span class="ms-2 text-xs text-muted">{{ t(`backup.trigger.${b.restart ? 'restart' : b.scheduleId ? 'schedule' : 'manual'}`) }}</span>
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
        />{{ b.offsiteOnly ? t('backup.offsiteOnly') : t('backup.offsiteShort') }}</span>
      </template>
      <template #actions-cell="{ row: { original: b } }">
        <div
          v-if="b.status === 'ok'"
          class="flex justify-end gap-1.5"
        >
          <UButton
            v-if="!b.offsiteOnly && (b.kind !== 'pg' || can('database:read'))"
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
      :description="restoring?.kind !== 'pg' ? t('backup.restoreFilesHint') : restoreOne ? t('backup.restorePgOneHint', { name: restoreOne }) : t('backup.restorePgHint')"
      @update:open="(v) => { if (!v) restoring = null }"
    >
      <template
        v-if="restoring?.kind === 'pg' && (restoreDbs === null || (restoreDbs && restoreDbs.length > 1))"
        #body
      >
        <UFormField
          v-if="restoreDbs === null"
          :label="t('backup.restoreOneName')"
          :help="t('backup.restoreOneNameHint')"
        >
          <UInput
            v-model="restoreName"
            class="w-full font-mono"
            maxlength="63"
          />
        </UFormField>
        <UFormField
          v-else-if="restoreDbs"
          :label="t('backup.restoreWhich')"
        >
          <URadioGroup
            v-model="restoreTarget"
            :items="[{ label: t('backup.restoreAll'), value: ALL }, ...restoreDbs.map(n => ({ label: n, value: `db:${n}` }))]"
          >
            <template #label="{ item }">
              <span :class="{ 'font-mono': item.value !== ALL }">{{ item.label }}</span>
            </template>
          </URadioGroup>
        </UFormField>
      </template>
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
      v-model:open="settingsOpen"
      :title="t('backup.settingsTitle')"
      :description="t('backup.settingsHint')"
    >
      <template #body>
        <div class="flex flex-col gap-5">
          <div class="grid gap-4 sm:grid-cols-2">
            <UFormField
              :label="t('backup.limitFiles')"
              :help="t('backup.limitHint')"
            >
              <UInputNumber
                v-model="settings.files"
                :min="1"
                class="w-full"
              />
            </UFormField>
            <UFormField
              v-if="data.kinds.includes('pg')"
              :label="t('backup.limitPg')"
              :help="t('backup.limitHint')"
            >
              <UInputNumber
                v-model="settings.pg"
                :min="1"
                class="w-full"
              />
            </UFormField>
          </div>
          <UFormField :label="t('backup.ruleLabel')">
            <URadioGroup
              v-model="settings.rule"
              :items="[{ label: t('backup.ruleDelete'), description: t('backup.ruleDeleteHint'), value: 'delete_oldest' }, { label: t('backup.ruleStop'), description: t('backup.ruleStopHint'), value: 'stop' }]"
            />
          </UFormField>
          <USwitch
            v-model="settings.countPinned"
            :label="t('backup.countPinned')"
            :description="t('backup.countPinnedHint')"
          />
          <UFormField
            :label="t('backup.filterLabel')"
            :help="t('backup.filterHint')"
          >
            <URadioGroup
              v-model="settings.mode"
              orientation="horizontal"
              class="mb-2"
              :items="[{ label: t('backup.filterExclude'), value: 'exclude' }, { label: t('backup.filterInclude'), value: 'include' }]"
            />
            <UTextarea
              v-model="settings.paths"
              :rows="4"
              autoresize
              class="w-full font-mono"
              :aria-label="t('backup.filterPaths')"
            />
          </UFormField>
          <USwitch
            v-model="settings.restart"
            :label="t('backup.restartLabel')"
            :description="t('backup.restartHint')"
          />
          <template v-if="settings.restart">
            <div class="grid gap-4 sm:grid-cols-2">
              <UFormField
                :label="t('backup.restartHours')"
                :help="t('backup.restartHoursHint')"
              >
                <UInputNumber
                  v-model="settings.minHours"
                  :min="0"
                  :max="8760"
                  class="w-full"
                />
              </UFormField>
              <UFormField
                :label="t('backup.restartDb')"
                :help="t('backup.restartDbHint')"
              >
                <USelect
                  v-model="settings.pgStackId"
                  :items="pgStacks"
                  class="w-full"
                />
              </UFormField>
            </div>
            <USwitch
              v-if="data.offsite || settings.restartOffsite"
              v-model="settings.restartOffsite"
              :label="t('backup.restartOffsite')"
              :description="t('backup.restartOffsiteHint')"
            />
          </template>
          <UFormField
            v-if="data.offsite || settings.offsiteDays"
            :label="t('backup.offsiteDays')"
            :help="t('backup.offsiteDaysHint')"
          >
            <UInputNumber
              v-model="settings.offsiteDays"
              :min="1"
              :max="3650"
              class="w-full"
            />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="t('common.cancel')"
            color="neutral"
            variant="ghost"
            @click="settingsOpen = false"
          />
          <UButton
            :label="t('common.save')"
            @click="saveSettings"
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
