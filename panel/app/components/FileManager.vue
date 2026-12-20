<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

/** Files under the stack's volumes/ dir: browse, edit text, upload, download, rename, delete. */
const props = defineProps<{ stackId: string, canWrite: boolean, staging?: boolean, configFiles?: { path: string, label: string }[] }>()
const { t } = useI18n()

interface Entry { name: string, type: 'file' | 'dir' | 'symlink', size: number, modifiedAt: string }

const toast = useToast()
const base = `/api/v1/stacks/${props.stackId}/files`
const cwd = ref('')
// 'staged' = files waiting for the next start through Chronos (only when the stack has staging on).
const area = ref<'volumes' | 'staged'>('volumes')
const staged = computed(() => area.value === 'staged')
const q = (path: string) => ({ path, area: area.value })
const join = (...parts: string[]) => parts.filter(Boolean).join('/')
const crumbs = computed(() => [{ label: 'volumes', path: '' }, ...cwd.value.split('/').filter(Boolean).map((p, i, a) => ({ label: p, path: a.slice(0, i + 1).join('/') }))])

const { data: entries, refresh, status, error } = await useFetch<Entry[]>(base, { query: { path: cwd, area }, default: () => [], server: false })
// Client-only fetch: the server renders it idle, the browser is already pending while hydrating. Spinner after mount only.
const mounted = ref(false)
onMounted(() => (mounted.value = true))

async function call(fn: () => Promise<unknown>, success?: string) {
  try {
    await fn()
    if (success) toast.add({ title: success, color: 'success' })
    return true
  } catch (e) {
    toast.add({ title: t('files.failed'), description: errorMessage(e), color: 'error' })
    return false
  } finally {
    await Promise.all([refresh(), props.staging ? refreshStaged() : undefined])
  }
}

interface Staged { count: number, files: { path: string, action: 'replace' | 'delete' }[], conflicts: string[] }
const { data: stagedInfo, refresh: refreshStaged } = await useFetch<Staged>(`/api/v1/stacks/${props.stackId}/staged`, { immediate: !!props.staging, server: false, default: () => ({ count: 0, files: [], conflicts: [] }) })
watch(() => props.staging, (on) => {
  if (on) void refreshStaged()
  else area.value = 'volumes'
})
watch(area, () => (cwd.value = ''))
const areaItems = computed(() => [
  { label: t('files.staged.live'), value: 'volumes' },
  { label: t('files.staged.tab', { n: stagedInfo.value.count }), value: 'staged' }
])
const discarding = ref(false)
async function discard() {
  if (await call(() => $fetch(`/api/v1/stacks/${props.stackId}/staged`, { method: 'DELETE' }), t('files.staged.discarded'))) discarding.value = false
}
/** Live file: stage a deletion (an empty `<path>.del` marker in the staged area). */
const markDelete = (e: Entry) => call(() => $fetch(`${base}/content`, { method: 'PUT', query: { path: `${join(cwd.value, e.name)}.del`, area: 'staged' }, body: '', headers: { 'content-type': 'application/octet-stream' } }), t('files.staged.marked', { name: e.name }))
const isMarker = (e: Entry) => staged.value && e.name.endsWith('.del')
const shownName = (e: Entry) => (isMarker(e) ? e.name.slice(0, -4) : e.name)
// A container-made top-level .staged folder in the live files is not Chronos's staged area.
const clash = (e: Entry) => !staged.value && cwd.value === '' && e.name === '.staged'

function open(e: Entry) {
  if (e.type === 'dir') cwd.value = join(cwd.value, e.name)
  else void edit(join(cwd.value, e.name))
}

// Editor
const MAX_EDIT = 2 * 1024 * 1024
const editing = ref<{ path: string, text: string, original: string } | null>(null)
async function edit(path: string) {
  try {
    const buf = await $fetch<ArrayBuffer>(`${base}/content`, { query: q(path), responseType: 'arrayBuffer' })
    if (buf.byteLength > MAX_EDIT) throw new Error(t('files.tooLarge'))
    const bytes = new Uint8Array(buf)
    if (bytes.includes(0)) throw new Error(t('files.binary'))
    const text = new TextDecoder().decode(bytes)
    editing.value = { path, text, original: text }
  } catch (e) {
    toast.add({ title: t('files.cannotOpen', { path }), description: errorMessage(e), color: 'error' })
  }
}
// Insert secret: ${secret:stack/KEY} refs this stack may use (own secret vars + shared with it).
const secrets = ref<StackSecrets | null>(null)
watch(editing, async (e) => {
  if (e && !secrets.value) secrets.value = await $fetch<StackSecrets>(`/api/v1/stacks/${props.stackId}/secrets`).catch(() => null)
})
const editor = useTemplateRef<{ textareaRef?: HTMLTextAreaElement }>('editor')
function insertAtCursor(text: string) {
  const f = editing.value!
  const el = editor.value?.textareaRef
  const at = el ? el.selectionStart : f.text.length
  const end = el ? el.selectionEnd : at
  f.text = f.text.slice(0, at) + text + f.text.slice(end)
  void nextTick(() => {
    el?.focus()
    el?.setSelectionRange(at + text.length, at + text.length)
  })
}
const secretItems = computed(() => {
  const s = secrets.value
  if (!s) return []
  const refs = [...s.own.map(o => secretRef(s.slug, o.key)), ...s.shared.map(x => secretRef(x.slug, x.key))]
  return refs.map(r => ({ label: r, class: 'font-mono', onSelect: () => insertAtCursor(r) }))
})
const notListed = computed(() => !!editing.value && editing.value.text.includes('${secret:') && !!secrets.value && !secrets.value.files.some(f => f.path === editing.value!.path))

async function save(close = false) {
  const f = editing.value!
  const ok = await call(() => $fetch(`${base}/content`, { method: 'PUT', query: q(f.path), body: f.text, headers: { 'content-type': 'application/octet-stream' } }), t('files.saved', { path: f.path }))
  if (ok) f.original = f.text
  if (ok && close) editing.value = null
}

// Upload: raw body per file, streamed to disk by the server. Large files go in pieces: a proxy in front of the panel
// may cap one request (Cloudflare: 100 MB); a failed piece is retried, a 409 resumes from the size the server has.
const CHUNK = 50 * 1024 ** 2
const octet = { 'content-type': 'application/octet-stream' }
const uploadInput = useTemplateRef('fileInput')
const uploading = ref<string | null>(null)
async function putFile(file: File) {
  const path = join(cwd.value, file.name)
  if (file.size <= CHUNK) return $fetch(`${base}/content`, { method: 'PUT', query: q(path), body: file, headers: octet })
  const upload = crypto.randomUUID()
  let offset = 0
  let tries = 0
  while (offset < file.size) {
    const end = Math.min(offset + CHUNK, file.size)
    uploading.value = `${file.name} (${Math.floor((offset / file.size) * 100)}%)`
    try {
      await $fetch(`${base}/chunk`, { method: 'PUT', query: { ...q(path), upload, offset, last: end === file.size ? '1' : '0' }, body: file.slice(offset, end), headers: octet })
      offset = end
      tries = 0
    } catch (e) {
      const err = e as { statusCode?: number, data?: { data?: { code?: string, size?: number } } }
      const resumable = !err.statusCode || err.data?.data?.code === 'upload_offset'
      if (!resumable || ++tries > 3) throw e
      if (typeof err.data?.data?.size === 'number') offset = err.data.data.size
    }
  }
}
async function upload(files: FileList | null) {
  for (const file of files ?? []) {
    uploading.value = file.name
    await call(() => putFile(file), t('files.uploaded', { name: file.name }))
  }
  uploading.value = null
  if (uploadInput.value) uploadInput.value.value = ''
}

// Name prompt shared by new folder / new file / rename
const prompt = ref<{ title: string, value: string, run: (v: string) => Promise<unknown> } | null>(null)
async function submitPrompt() {
  const p = prompt.value!
  if (await call(() => p.run(p.value.trim()))) prompt.value = null
}
const newFolder = () => (prompt.value = { title: t('files.newFolder'), value: '', run: v => $fetch(`${base}/mkdir`, { method: 'POST', body: { path: join(cwd.value, v), area: area.value } }) })
const newFile = () => (prompt.value = { title: t('files.newFile'), value: '', run: v => $fetch(`${base}/content`, { method: 'PUT', query: q(join(cwd.value, v)), body: '', headers: { 'content-type': 'application/octet-stream' } }) })
const rename = (e: Entry) => (prompt.value = { title: t('files.rename', { name: e.name }), value: e.name, run: v => $fetch(`${base}/move`, { method: 'POST', body: { from: join(cwd.value, e.name), to: join(cwd.value, v), area: area.value } }) })

const deleting = ref<Entry | null>(null)
async function remove() {
  const e = deleting.value!
  if (await call(() => $fetch(base, { method: 'DELETE', query: q(join(cwd.value, e.name)) }), t('files.deleted', { name: e.name }))) deleting.value = null
}

// Extract: a job (big worlds take a while); its output shows in a modal, the list refreshes when it ends.
const isArchive = (e: Entry) => e.type === 'file' && /.(zip|tar|tar.gz|tgz)$/i.test(e.name)
const extractRun = ref<string | null>(null)
const extracted = () => Promise.all([refresh(), props.staging ? refreshStaged() : undefined])
const extract = (e: Entry) => call(async () => {
  extractRun.value = (await $fetch<{ id: string }>(`${base}/extract`, { method: 'POST', body: { path: join(cwd.value, e.name), area: area.value } })).id
})

const downloadUrl = (e: Entry) => `${base}/content?path=${encodeURIComponent(join(cwd.value, e.name))}&area=${area.value}`
const folderUrl = (path: string) => `${base}/folder?path=${encodeURIComponent(path)}&area=${area.value}`
// The browser waits without a sign until the archive is packed, and shows a refusal only as a failed download.
const packing = () => toast.add({ title: t('files.packing'), description: t('files.packingHint') })
const icon = (e: Entry) => (e.type === 'dir' ? 'i-lucide-folder' : e.type === 'symlink' ? 'i-lucide-link' : 'i-lucide-file')
function formatSize(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KiB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MiB` : `${(n / 1024 ** 3).toFixed(2)} GiB`
}

const columns = computed<TableColumn<Entry>[]>(() => [
  { accessorKey: 'name', header: t('files.colName') },
  { accessorKey: 'size', header: t('files.colSize') },
  { accessorKey: 'modifiedAt', header: t('files.colModified'), meta: wideOnly },
  { id: 'actions' }
])
</script>

<template>
  <div class="space-y-3">
    <div
      v-if="configFiles?.length && !staged"
      class="flex flex-wrap items-center gap-2"
    >
      <span class="text-sm text-muted">{{ t('files.config') }}</span>
      <UButton
        v-for="f in configFiles"
        :key="f.path"
        :label="f.label"
        icon="i-lucide-file-cog"
        color="neutral"
        variant="outline"
        size="xs"
        @click="edit(f.path)"
      />
    </div>

    <UTabs
      v-if="staging"
      v-model="area"
      :items="areaItems"
      :content="false"
      size="sm"
      class="w-fit"
    />
    <div
      v-if="staged"
      class="space-y-2"
    >
      <p class="text-sm text-muted">
        {{ t('files.staged.note') }}
      </p>
      <UAlert
        v-if="stagedInfo.conflicts.length"
        color="warning"
        variant="subtle"
        :title="t('files.staged.conflicts')"
      >
        <template #description>
          <ul class="font-mono text-xs">
            <li
              v-for="c in stagedInfo.conflicts"
              :key="c"
            >
              {{ c }}
            </li>
          </ul>
        </template>
      </UAlert>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <UBreadcrumb
        :items="crumbs.map(c => ({ label: c.label, onClick: () => (cwd = c.path) }))"
        class="flex-1"
      />
      <UButton
        :to="folderUrl(cwd)"
        external
        download
        :label="t('files.downloadFolder')"
        icon="i-lucide-folder-down"
        color="neutral"
        variant="ghost"
        size="sm"
        @click="packing"
      />
      <template v-if="canWrite">
        <UButton
          v-if="staged"
          :label="t('files.staged.discard')"
          icon="i-lucide-undo-2"
          color="neutral"
          variant="outline"
          size="sm"
          :disabled="!stagedInfo.count"
          @click="discarding = true"
        />
        <UButton
          :label="t('files.newFolder')"
          icon="i-lucide-folder-plus"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="newFolder"
        />
        <UButton
          :label="t('files.newFile')"
          icon="i-lucide-file-plus"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="newFile"
        />
        <UButton
          :label="uploading ? t('files.uploading', { name: uploading }) : t('files.upload')"
          icon="i-lucide-upload"
          size="sm"
          :loading="!!uploading"
          @click="uploadInput?.click()"
        />
        <input
          ref="fileInput"
          type="file"
          multiple
          class="hidden"
          @change="upload(($event.target as HTMLInputElement).files)"
        >
      </template>
      <UButton
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="ghost"
        size="sm"
        :aria-label="t('files.refresh')"
        :loading="mounted && status === 'pending'"
        @click="() => refresh()"
      />
    </div>

    <UAlert
      v-if="error"
      color="error"
      variant="subtle"
      :title="errorMessage(error)"
    />

    <UTable
      :data="entries"
      :columns="columns"
    >
      <template #name-cell="{ row }">
        <button
          type="button"
          class="flex items-center gap-2 font-mono text-highlighted hover:text-primary"
          @click="open(row.original)"
        >
          <UIcon
            :name="icon(row.original)"
            class="size-4 shrink-0 text-muted"
          />
          {{ shownName(row.original) }}
        </button>
        <UBadge
          v-if="isMarker(row.original)"
          :label="t('files.staged.deleted')"
          color="neutral"
          variant="subtle"
          class="ms-2"
        />
        <UBadge
          v-if="clash(row.original)"
          :label="t('files.staged.clash')"
          color="warning"
          variant="subtle"
          class="ms-2"
        />
      </template>
      <template #size-cell="{ row }">
        <span class="font-mono text-xs text-muted">{{ row.original.type === 'file' ? formatSize(row.original.size) : '—' }}</span>
      </template>
      <template #modifiedAt-cell="{ row }">
        <span
          class="font-mono text-xs text-muted"
          :title="timeAgo(row.original.modifiedAt)"
        >{{ formatDate(row.original.modifiedAt) }}</span>
      </template>
      <template #actions-cell="{ row }">
        <div class="flex justify-end gap-1">
          <UButton
            v-if="row.original.type === 'file'"
            :to="downloadUrl(row.original)"
            external
            download
            icon="i-lucide-download"
            color="neutral"
            variant="ghost"
            size="xs"
            :aria-label="t('files.download')"
          />
          <UButton
            v-else-if="row.original.type === 'dir'"
            :to="folderUrl(join(cwd, row.original.name))"
            external
            download
            icon="i-lucide-folder-down"
            color="neutral"
            variant="ghost"
            size="xs"
            :aria-label="t('files.downloadFolder')"
            :title="t('files.downloadFolder')"
            @click="packing"
          />
          <template v-if="canWrite">
            <UButton
              v-if="isArchive(row.original)"
              icon="i-lucide-package-open"
              color="neutral"
              variant="ghost"
              size="xs"
              :aria-label="t('files.extract')"
              :title="t('files.extract')"
              @click="extract(row.original)"
            />
            <UButton
              v-if="staging && !staged && row.original.type === 'file'"
              icon="i-lucide-file-x"
              color="neutral"
              variant="ghost"
              size="xs"
              :aria-label="t('files.staged.markDelete')"
              @click="markDelete(row.original)"
            />
            <UButton
              icon="i-lucide-pencil-line"
              color="neutral"
              variant="ghost"
              size="xs"
              :aria-label="t('files.renameLabel')"
              @click="rename(row.original)"
            />
            <UButton
              icon="i-lucide-trash-2"
              color="neutral"
              variant="ghost"
              size="xs"
              class="hover:text-error"
              :aria-label="t('files.delete')"
              @click="deleting = row.original"
            />
          </template>
        </div>
      </template>
      <template #empty>
        <div class="py-6 text-center text-muted">
          {{ t('files.empty') }}
        </div>
      </template>
    </UTable>

    <UModal
      :open="!!editing"
      :title="editing?.path"
      :ui="{ content: 'max-w-5xl' }"
      @update:open="(v) => { if (!v) editing = null }"
    >
      <template #body>
        <UTextarea
          v-if="editing"
          ref="editor"
          v-model="editing.text"
          :rows="28"
          class="w-full font-mono text-xs"
          spellcheck="false"
          :disabled="!canWrite"
        />
      </template>
      <template #footer>
        <div class="flex w-full flex-wrap items-center gap-3">
          <span class="me-auto text-xs text-muted">{{ notListed ? t('secrets.notListed') : t('files.restartHint') }}</span>
          <UDropdownMenu
            v-if="canWrite"
            :items="secretItems.length ? secretItems : [{ label: t('secrets.noneAvailable'), disabled: true }]"
          >
            <UButton
              :label="t('secrets.insert')"
              icon="i-lucide-key-round"
              trailing-icon="i-lucide-chevron-down"
              color="neutral"
              variant="outline"
            />
          </UDropdownMenu>
          <UFieldGroup v-if="canWrite">
            <UButton
              :label="t('common.save')"
              :disabled="editing?.text === editing?.original"
              @click="save()"
            />
            <UButton
              :label="t('common.saveClose')"
              variant="soft"
              :disabled="editing?.text === editing?.original"
              @click="save(true)"
            />
          </UFieldGroup>
        </div>
      </template>
    </UModal>

    <UModal
      :open="!!prompt"
      :title="prompt?.title"
      @update:open="(v) => { if (!v) prompt = null }"
    >
      <template #body>
        <form
          id="file-prompt"
          @submit.prevent="submitPrompt"
        >
          <UInput
            v-if="prompt"
            v-model="prompt.value"
            class="w-full"
            autofocus
          />
        </form>
      </template>
      <template #footer>
        <UButton
          type="submit"
          form="file-prompt"
          :label="t('files.ok')"
          :disabled="!prompt?.value.trim()"
        />
      </template>
    </UModal>

    <UModal
      :open="!!extractRun"
      :title="t('files.extractTitle')"
      :ui="{ content: 'max-w-3xl' }"
      @update:open="(v) => { if (!v) extractRun = null }"
    >
      <template #body>
        <RunOutput
          v-if="extractRun"
          :run-id="extractRun"
          @finished="extracted"
        />
      </template>
    </UModal>

    <UModal
      :open="discarding"
      :title="t('files.staged.discardTitle')"
      :description="t('files.staged.discardHint')"
      @update:open="(v) => { discarding = v }"
    >
      <template #footer>
        <UButton
          :label="t('files.staged.discardConfirm')"
          color="neutral"
          @click="discard"
        />
      </template>
    </UModal>

    <UModal
      :open="!!deleting"
      :title="t('files.deleteTitle', { name: deleting?.name })"
      :description="deleting?.type === 'dir' ? t('files.deleteDir') : t('files.cannotUndo')"
      @update:open="(v) => { if (!v) deleting = null }"
    >
      <template #footer>
        <UButton
          :label="t('common.delete')"
          color="error"
          @click="remove"
        />
      </template>
    </UModal>
  </div>
</template>
