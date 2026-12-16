<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

interface Token {
  id: string
  name: string
  prefix: string
  scopes: string[]
  resourceIds: string[]
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
  kind: string
}

/** List + create + revoke tokens at `endpoint` (GET list, POST create). Revoke is always /api/v1/tokens/:id. */
const props = defineProps<{ endpoint: string, allowedScopes: readonly string[] }>()

const createOpen = ref(false)
defineExpose({ openCreate: () => (createOpen.value = true) })

const toast = useToast()
const { t } = useI18n()
const { can } = useScopes()
const { data: all, refresh } = await useFetch<Token[]>(() => props.endpoint, { default: () => [] })
// Agent sign-ins (kind oauth) have their own section, AgentGrants.
const tokens = computed(() => all.value.filter(tk => tk.kind !== 'oauth'))

const { data: stacks, execute: loadStacks } = useFetch<{ id: string, name: string }[]>('/api/v1/stacks', { default: () => [], immediate: false })
const stackItems = computed(() => stacks.value.map(s => ({ label: s.name, value: s.id })))
watch(createOpen, (open) => {
  if (open && can('stack:read')) loadStacks()
})

const columns = computed<TableColumn<Token>[]>(() => [
  { accessorKey: 'name', header: t('common.name') },
  { accessorKey: 'prefix', header: t('tokens.colToken'), meta: wideOnly },
  { accessorKey: 'scopes', header: t('tokens.colScopes'), meta: wideOnly },
  { accessorKey: 'lastUsedAt', header: t('tokens.colLastUsed'), meta: wideOnly },
  { accessorKey: 'expiresAt', header: t('tokens.colExpires'), meta: wideOnly },
  { id: 'status', header: t('common.status') },
  { id: 'actions' }
])

const created = ref<string | null>(null)
const form = reactive({ name: '', scopes: [] as string[], resourceIds: [] as string[], expiresInDays: undefined as number | undefined })
const saving = ref(false)

async function create() {
  saving.value = true
  try {
    const res = await $fetch<{ token: string }>(props.endpoint, {
      method: 'POST',
      body: { name: form.name, scopes: form.scopes, resourceIds: form.resourceIds, expiresInDays: form.expiresInDays || null }
    })
    created.value = res.token
    createOpen.value = false
    Object.assign(form, { name: '', scopes: [], resourceIds: [], expiresInDays: undefined })
    await refresh()
  } catch (e) {
    toast.add({ title: t('tokens.createFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    saving.value = false
  }
}

async function revoke(tk: Token) {
  try {
    await $fetch(`/api/v1/tokens/${tk.id}`, { method: 'DELETE' })
    toast.add({ title: t('tokens.revoked', { name: tk.name }), color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('tokens.revokeFailed'), description: errorMessage(e), color: 'error' })
  }
}

async function renew(tk: Token) {
  try {
    await $fetch(`/api/v1/tokens/${tk.id}/renew`, { method: 'POST' })
    toast.add({ title: t('tokens.renewed', { name: tk.name }), color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('tokens.renewFailed'), description: errorMessage(e), color: 'error' })
  }
}

async function copy() {
  await navigator.clipboard.writeText(created.value!)
  toast.add({ title: t('tokens.copied'), color: 'success' })
}

const isExpired = (tk: Token) => !!tk.expiresAt && new Date(tk.expiresAt) < new Date()

/** Allowed scopes grouped by resource ("server:files:read" -> "server"), for the checkbox grid. */
const scopeGroups = computed(() => {
  const g: Record<string, string[]> = {}
  for (const s of props.allowedScopes) (g[s.split(':')[0]!] ??= []).push(s)
  return Object.entries(g)
})
function toggleScope(s: string, on: boolean | 'indeterminate') {
  form.scopes = on === true ? withReadScopes([...form.scopes, s], x => props.allowedScopes.includes(x)) : form.scopes.filter(x => x !== s)
}
const allScopes = (tk: Token) => props.allowedScopes.length > 0 && props.allowedScopes.every(s => tk.scopes.includes(s))
</script>

<template>
  <div class="space-y-4">
    <UTable
      :data="tokens"
      :columns="columns"
    >
      <template #name-cell="{ row }">
        <span class="font-mono text-highlighted">{{ row.original.name }}</span>
      </template>
      <template #prefix-cell="{ row }">
        <span class="font-mono text-xs text-muted">{{ row.original.prefix }}…</span>
      </template>
      <template #scopes-cell="{ row }">
        <div class="flex max-w-md flex-wrap gap-1 font-mono text-[11px]">
          <span
            v-if="allScopes(row.original)"
            class="border border-default px-1 text-toned"
          >{{ t('tokens.all', { n: row.original.scopes.length }) }}</span>
          <template v-else>
            <span
              v-for="s in row.original.scopes"
              :key="s"
              class="border border-default px-1 text-toned"
            >{{ s }}</span>
          </template>
          <span
            v-if="row.original.resourceIds.length"
            class="border border-info/50 px-1 text-info"
          >{{ t('tokens.stacksOnly', { n: row.original.resourceIds.length }) }}</span>
        </div>
      </template>
      <template #lastUsedAt-cell="{ row }">
        <span
          class="font-mono text-xs text-muted"
          :title="formatDate(row.original.lastUsedAt)"
        >{{ row.original.lastUsedAt ? timeAgo(row.original.lastUsedAt) : t('common.never') }}</span>
      </template>
      <template #expiresAt-cell="{ row }">
        <span class="font-mono text-xs text-muted">{{ row.original.expiresAt ? formatDate(row.original.expiresAt).slice(0, 10) : t('common.never') }}</span>
      </template>
      <template #status-cell="{ row }">
        <span class="flex items-center gap-2">
          <span
            class="size-2 rounded-full"
            :class="row.original.revokedAt || isExpired(row.original) ? 'bg-(--ui-text-dimmed)' : 'bg-success'"
          />
          <span class="label-caps text-muted">{{ row.original.revokedAt ? t('tokens.statusRevoked') : isExpired(row.original) ? t('tokens.statusExpired') : t('tokens.statusActive') }}</span>
        </span>
      </template>
      <template #actions-cell="{ row }">
        <div class="flex justify-end">
          <UButton
            v-if="!row.original.revokedAt && row.original.expiresAt"
            :label="t('tokens.renew')"
            color="neutral"
            variant="ghost"
            size="xs"
            @click="renew(row.original)"
          />
          <UButton
            v-if="!row.original.revokedAt"
            :label="t('tokens.revoke')"
            color="neutral"
            variant="ghost"
            size="xs"
            class="hover:text-error"
            @click="revoke(row.original)"
          />
        </div>
      </template>
      <template #empty>
        <span class="label-caps text-dimmed">{{ t('tokens.none') }}</span>
      </template>
    </UTable>

    <UModal
      v-model:open="createOpen"
      :title="t('tokens.newTitle')"
    >
      <template #body>
        <form
          id="create-token"
          class="space-y-4"
          @submit.prevent="create"
        >
          <UFormField
            :label="t('common.name')"
            required
          >
            <UInput
              v-model="form.name"
              class="w-full"
              placeholder="ci-deploy"
            />
          </UFormField>
          <UFormField
            :label="t('tokens.colScopes')"
            required
          >
            <div class="grid gap-x-4 gap-y-3 rounded-sm border border-default p-3 sm:grid-cols-2">
              <fieldset
                v-for="[group, scopes] in scopeGroups"
                :key="group"
                class="space-y-1"
              >
                <legend class="mb-1 label-caps text-dimmed">
                  {{ group }}
                </legend>
                <UCheckbox
                  v-for="s in scopes"
                  :id="`token-scope-${s}`"
                  :key="s"
                  :model-value="form.scopes.includes(s)"
                  :disabled="readScopeLocked(form.scopes, s)"
                  :label="s.slice(group.length + 1)"
                  :ui="{ label: 'font-mono text-xs' }"
                  @update:model-value="(v) => toggleScope(s, v)"
                />
              </fieldset>
            </div>
          </UFormField>
          <UFormField
            v-if="can('stack:read')"
            :label="t('users.stacks')"
            :help="t('oauth.stacksHelp')"
          >
            <USelectMenu
              v-model="form.resourceIds"
              :items="stackItems"
              value-key="value"
              multiple
              :placeholder="t('users.allStacks')"
              class="w-full"
            />
          </UFormField>
          <UFormField
            :label="t('tokens.expires')"
            :help="t('tokens.expiresHelp')"
          >
            <UInput
              v-model.number="form.expiresInDays"
              type="number"
              min="1"
              class="w-full"
            />
          </UFormField>
        </form>
      </template>
      <template #footer>
        <UButton
          :label="t('common.cancel')"
          color="neutral"
          variant="ghost"
          @click="createOpen = false"
        />
        <UButton
          type="submit"
          form="create-token"
          :label="t('common.create')"
          :loading="saving"
          :disabled="!form.name || !form.scopes.length"
        />
      </template>
    </UModal>

    <UModal
      :open="!!created"
      :title="t('tokens.createdTitle')"
      :description="t('tokens.createdHint')"
      @update:open="(o) => { if (!o) created = null }"
    >
      <template #body>
        <div class="flex items-center gap-2">
          <code class="flex-1 break-all rounded-sm border border-default bg-elevated p-2 font-mono text-sm text-highlighted">{{ created }}</code>
          <UButton
            icon="i-lucide-copy"
            color="neutral"
            variant="outline"
            :aria-label="t('tokens.copy')"
            @click="copy"
          />
        </div>
      </template>
      <template #footer>
        <UButton
          :label="t('tokens.done')"
          @click="created = null"
        />
      </template>
    </UModal>
  </div>
</template>
