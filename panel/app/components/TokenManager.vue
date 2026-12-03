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
}

/** List + create + revoke tokens at `endpoint` (GET list, POST create). Revoke is always /api/v1/tokens/:id. */
const props = defineProps<{ endpoint: string, allowedScopes: readonly string[] }>()

const toast = useToast()
const { data: tokens, refresh } = await useFetch<Token[]>(() => props.endpoint, { default: () => [] })

const columns: TableColumn<Token>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'prefix', header: 'Token' },
  { accessorKey: 'scopes', header: 'Scopes' },
  { accessorKey: 'lastUsedAt', header: 'Last used' },
  { accessorKey: 'expiresAt', header: 'Expires' },
  { id: 'status', header: 'Status' },
  { id: 'actions' }
]

const createOpen = ref(false)
const created = ref<string | null>(null)
const form = reactive({ name: '', scopes: [] as string[], expiresInDays: undefined as number | undefined })
const saving = ref(false)

async function create() {
  saving.value = true
  try {
    const res = await $fetch<{ token: string }>(props.endpoint, {
      method: 'POST',
      body: { name: form.name, scopes: form.scopes, expiresInDays: form.expiresInDays || null }
    })
    created.value = res.token
    createOpen.value = false
    Object.assign(form, { name: '', scopes: [], expiresInDays: undefined })
    await refresh()
  } catch (e) {
    toast.add({ title: 'Could not create token', description: errorMessage(e), color: 'error' })
  } finally {
    saving.value = false
  }
}

async function revoke(t: Token) {
  try {
    await $fetch(`/api/v1/tokens/${t.id}`, { method: 'DELETE' })
    toast.add({ title: `Revoked ${t.name}`, color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: 'Could not revoke token', description: errorMessage(e), color: 'error' })
  }
}

async function copy() {
  await navigator.clipboard.writeText(created.value!)
  toast.add({ title: 'Copied', color: 'success' })
}

function isExpired(t: Token) {
  return !!t.expiresAt && new Date(t.expiresAt) < new Date()
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex justify-end">
      <UButton
        icon="i-lucide-plus"
        label="New token"
        @click="createOpen = true"
      />
    </div>

    <UTable
      :data="tokens"
      :columns="columns"
    >
      <template #prefix-cell="{ row }">
        <code class="text-xs">{{ row.original.prefix }}…</code>
      </template>
      <template #scopes-cell="{ row }">
        <div class="flex max-w-md flex-wrap gap-1">
          <UBadge
            v-for="s in row.original.scopes"
            :key="s"
            :label="s"
            color="neutral"
            variant="subtle"
            size="sm"
          />
        </div>
      </template>
      <template #lastUsedAt-cell="{ row }">
        {{ formatDate(row.original.lastUsedAt) }}
      </template>
      <template #expiresAt-cell="{ row }">
        {{ row.original.expiresAt ? formatDate(row.original.expiresAt) : 'never' }}
      </template>
      <template #status-cell="{ row }">
        <UBadge
          v-if="row.original.revokedAt"
          label="revoked"
          color="error"
          variant="subtle"
        />
        <UBadge
          v-else-if="isExpired(row.original)"
          label="expired"
          color="warning"
          variant="subtle"
        />
        <UBadge
          v-else
          label="active"
          color="success"
          variant="subtle"
        />
      </template>
      <template #actions-cell="{ row }">
        <UButton
          v-if="!row.original.revokedAt"
          label="Revoke"
          color="error"
          variant="ghost"
          size="sm"
          @click="revoke(row.original)"
        />
      </template>
    </UTable>

    <UModal
      v-model:open="createOpen"
      title="New API token"
    >
      <template #body>
        <form
          id="create-token"
          class="space-y-4"
          @submit.prevent="create"
        >
          <UFormField
            label="Name"
            required
          >
            <UInput
              v-model="form.name"
              class="w-full"
              placeholder="ci-deploy"
            />
          </UFormField>
          <UFormField
            label="Scopes"
            required
          >
            <USelectMenu
              v-model="form.scopes"
              :items="[...allowedScopes]"
              multiple
              class="w-full"
              placeholder="Select scopes"
            />
          </UFormField>
          <UFormField
            label="Expires in (days)"
            help="Leave empty for no expiry."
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
          type="submit"
          form="create-token"
          label="Create"
          :loading="saving"
          :disabled="!form.name || !form.scopes.length"
        />
      </template>
    </UModal>

    <UModal
      :open="!!created"
      title="Token created"
      description="Copy it now. It will not be shown again."
      :dismissible="false"
      :close="false"
    >
      <template #body>
        <div class="flex items-center gap-2">
          <code class="flex-1 break-all rounded bg-elevated p-2 text-sm">{{ created }}</code>
          <UButton
            icon="i-lucide-copy"
            color="neutral"
            variant="outline"
            aria-label="Copy token"
            @click="copy"
          />
        </div>
      </template>
      <template #footer>
        <UButton
          label="Done"
          @click="created = null"
        />
      </template>
    </UModal>
  </div>
</template>
