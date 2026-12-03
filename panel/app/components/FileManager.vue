<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

/** Files under the stack's volumes/ dir: browse, edit text, upload, download, rename, delete. */
const props = defineProps<{ stackId: string, canWrite: boolean, configFiles?: { path: string, label: string }[] }>()

interface Entry { name: string, type: 'file' | 'dir' | 'symlink', size: number, modifiedAt: string }

const toast = useToast()
const base = `/api/v1/stacks/${props.stackId}/files`
const cwd = ref('')
const join = (...parts: string[]) => parts.filter(Boolean).join('/')
const crumbs = computed(() => [{ label: 'volumes', path: '' }, ...cwd.value.split('/').filter(Boolean).map((p, i, a) => ({ label: p, path: a.slice(0, i + 1).join('/') }))])

const { data: entries, refresh, status, error } = await useFetch<Entry[]>(base, { query: { path: cwd }, default: () => [], server: false })

async function call(fn: () => Promise<unknown>, success?: string) {
  try {
    await fn()
    if (success) toast.add({ title: success, color: 'success' })
    return true
  } catch (e) {
    toast.add({ title: 'Failed', description: errorMessage(e), color: 'error' })
    return false
  } finally {
    await refresh()
  }
}

function open(e: Entry) {
  if (e.type === 'dir') cwd.value = join(cwd.value, e.name)
  else void edit(join(cwd.value, e.name))
}

// Editor
const MAX_EDIT = 2 * 1024 * 1024
const editing = ref<{ path: string, text: string, original: string } | null>(null)
async function edit(path: string) {
  try {
    const buf = await $fetch<ArrayBuffer>(`${base}/content`, { query: { path }, responseType: 'arrayBuffer' })
    if (buf.byteLength > MAX_EDIT) throw new Error('File is larger than 2 MiB; download it instead.')
    const bytes = new Uint8Array(buf)
    if (bytes.includes(0)) throw new Error('Binary file; download it instead.')
    const text = new TextDecoder().decode(bytes)
    editing.value = { path, text, original: text }
  } catch (e) {
    toast.add({ title: `Cannot open ${path}`, description: errorMessage(e), color: 'error' })
  }
}
async function save() {
  const f = editing.value!
  const ok = await call(() => $fetch(`${base}/content`, { method: 'PUT', query: { path: f.path }, body: f.text, headers: { 'content-type': 'application/octet-stream' } }), `Saved ${f.path}`)
  if (ok) f.original = f.text
}

// Upload: raw body per file, streamed to disk by the server.
const uploadInput = useTemplateRef('fileInput')
const uploading = ref<string | null>(null)
async function upload(files: FileList | null) {
  for (const file of files ?? []) {
    uploading.value = file.name
    await call(() => $fetch(`${base}/content`, { method: 'PUT', query: { path: join(cwd.value, file.name) }, body: file, headers: { 'content-type': 'application/octet-stream' } }), `Uploaded ${file.name}`)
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
const newFolder = () => (prompt.value = { title: 'New folder', value: '', run: v => $fetch(`${base}/mkdir`, { method: 'POST', body: { path: join(cwd.value, v) } }) })
const newFile = () => (prompt.value = { title: 'New file', value: '', run: v => $fetch(`${base}/content`, { method: 'PUT', query: { path: join(cwd.value, v) }, body: '', headers: { 'content-type': 'application/octet-stream' } }) })
const rename = (e: Entry) => (prompt.value = { title: `Rename ${e.name}`, value: e.name, run: v => $fetch(`${base}/move`, { method: 'POST', body: { from: join(cwd.value, e.name), to: join(cwd.value, v) } }) })

const deleting = ref<Entry | null>(null)
async function remove() {
  const e = deleting.value!
  if (await call(() => $fetch(base, { method: 'DELETE', query: { path: join(cwd.value, e.name) } }), `Deleted ${e.name}`)) deleting.value = null
}

const downloadUrl = (e: Entry) => `${base}/content?path=${encodeURIComponent(join(cwd.value, e.name))}`
const icon = (e: Entry) => (e.type === 'dir' ? 'i-lucide-folder' : e.type === 'symlink' ? 'i-lucide-link' : 'i-lucide-file')
function formatSize(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KiB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MiB` : `${(n / 1024 ** 3).toFixed(2)} GiB`
}

const columns: TableColumn<Entry>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'size', header: 'Size' },
  { accessorKey: 'modifiedAt', header: 'Modified' },
  { id: 'actions' }
]
</script>

<template>
  <div class="space-y-3">
    <div
      v-if="configFiles?.length"
      class="flex flex-wrap items-center gap-2"
    >
      <span class="text-sm text-muted">Config</span>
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

    <div class="flex flex-wrap items-center gap-2">
      <UBreadcrumb
        :items="crumbs.map(c => ({ label: c.label, onClick: () => (cwd = c.path) }))"
        class="flex-1"
      />
      <template v-if="canWrite">
        <UButton
          label="New folder"
          icon="i-lucide-folder-plus"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="newFolder"
        />
        <UButton
          label="New file"
          icon="i-lucide-file-plus"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="newFile"
        />
        <UButton
          :label="uploading ? `Uploading ${uploading}` : 'Upload'"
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
        aria-label="Refresh"
        :loading="status === 'pending'"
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
          {{ row.original.name }}
        </button>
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
            aria-label="Download"
          />
          <template v-if="canWrite">
            <UButton
              icon="i-lucide-pencil-line"
              color="neutral"
              variant="ghost"
              size="xs"
              aria-label="Rename"
              @click="rename(row.original)"
            />
            <UButton
              icon="i-lucide-trash-2"
              color="neutral"
              variant="ghost"
              size="xs"
              class="hover:text-error"
              aria-label="Delete"
              @click="deleting = row.original"
            />
          </template>
        </div>
      </template>
      <template #empty>
        <div class="py-6 text-center text-muted">
          Empty. Files appear here once the stack has run, or upload some.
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
          v-model="editing.text"
          :rows="28"
          class="w-full font-mono text-xs"
          spellcheck="false"
          :disabled="!canWrite"
        />
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-between">
          <span class="text-xs text-muted">Most servers read config on start: restart to apply.</span>
          <UButton
            v-if="canWrite"
            label="Save"
            :disabled="editing?.text === editing?.original"
            @click="save"
          />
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
          label="OK"
          :disabled="!prompt?.value.trim()"
        />
      </template>
    </UModal>

    <UModal
      :open="!!deleting"
      :title="`Delete ${deleting?.name}?`"
      :description="deleting?.type === 'dir' ? 'The folder and everything in it is deleted.' : 'This cannot be undone.'"
      @update:open="(v) => { if (!v) deleting = null }"
    >
      <template #footer>
        <UButton
          label="Delete"
          color="error"
          @click="remove"
        />
      </template>
    </UModal>
  </div>
</template>
