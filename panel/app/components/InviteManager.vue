<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

/** One-time sign-up links (admin:users): create with role + stack access, copy the URL once, revoke open ones. */
interface Invite {
  id: string
  role: string
  resourceIds: string[]
  note: string
  expiresAt: string
  usedAt: string | null
  createdAt: string
  createdBy: string | null
  usedBy: string | null
}
const props = defineProps<{ roleItems: { label: string, value: string }[], stackItems: { label: string, value: string }[] }>()

const { t } = useI18n()
const toast = useToast()
const { data: invites, refresh } = await useFetch<Invite[]>('/api/v1/invites', { default: () => [] })
const open = computed(() => invites.value.filter(i => !i.usedAt))
const status = (i: Invite) => i.usedAt ? 'used' : new Date(i.expiresAt) < new Date() ? 'expired' : 'open'

const columns = computed<TableColumn<Invite>[]>(() => [
  { accessorKey: 'role', header: t('users.role') },
  { id: 'stacks', header: t('users.stacks'), meta: wideOnly },
  { accessorKey: 'note', header: t('invites.note'), meta: wideOnly },
  { accessorKey: 'expiresAt', header: t('tokens.colExpires') },
  { id: 'status', header: t('common.status') },
  { id: 'actions' }
])

const createOpen = ref(false)
const form = reactive({ role: 'viewer', resourceIds: [] as string[], expiresInDays: 7, note: '' })
const created = ref<string | null>(null)
async function create() {
  try {
    const r = await $fetch<{ url: string }>('/api/v1/invites', { method: 'POST', body: { ...form } })
    created.value = r.url
    createOpen.value = false
    Object.assign(form, { role: 'viewer', resourceIds: [], expiresInDays: 7, note: '' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('invites.failed'), description: errorMessage(e), color: 'error' })
  }
}
async function revoke(i: Invite) {
  try {
    await $fetch(`/api/v1/invites/${i.id}`, { method: 'DELETE' })
    toast.add({ title: t('invites.revoked'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('invites.failed'), description: errorMessage(e), color: 'error' })
  } finally {
    await refresh()
  }
}
async function copy() {
  await navigator.clipboard.writeText(created.value!)
  toast.add({ title: t('tokens.copied'), color: 'success' })
}
</script>

<template>
  <section class="space-y-3">
    <div class="flex items-center gap-2">
      <h2 class="text-sm font-semibold text-highlighted">
        {{ t('invites.title') }}
      </h2>
      <span class="text-xs text-muted">{{ t('invites.openCount', { n: open.length }) }}</span>
      <UButton
        icon="i-lucide-link"
        :label="t('invites.new')"
        size="sm"
        color="neutral"
        variant="outline"
        class="ms-auto"
        @click="createOpen = true"
      />
    </div>
    <UTable
      :data="invites"
      :columns="columns"
    >
      <template #role-cell="{ row }">
        <span class="text-toned">{{ roleLabel(t, row.original.role) }}</span>
      </template>
      <template #stacks-cell="{ row }">
        <span class="text-xs text-muted">{{ row.original.resourceIds.length ? t('users.someStacks', { n: row.original.resourceIds.length }) : t('users.allStacks') }}</span>
      </template>
      <template #expiresAt-cell="{ row }">
        <span class="font-mono text-xs text-muted">{{ formatDate(row.original.expiresAt) }}</span>
      </template>
      <template #status-cell="{ row }">
        <span class="label-caps text-muted">
          {{ t(`invites.status.${status(row.original)}`) }}<template v-if="row.original.usedBy"> · <span class="font-mono normal-case">{{ row.original.usedBy }}</span></template>
        </span>
      </template>
      <template #actions-cell="{ row }">
        <div class="flex justify-end">
          <UButton
            v-if="!row.original.usedAt"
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
        <span class="label-caps text-dimmed">{{ t('invites.none') }}</span>
      </template>
    </UTable>

    <UModal
      v-model:open="createOpen"
      :title="t('invites.new')"
      :description="t('invites.newHint')"
    >
      <template #body>
        <form
          id="create-invite"
          class="space-y-4"
          @submit.prevent="create"
        >
          <UFormField :label="t('users.role')">
            <USelect
              v-model="form.role"
              :items="props.roleItems"
              class="w-full"
            />
          </UFormField>
          <UFormField
            :label="t('users.stacks')"
            :help="t('users.stacksHelp')"
          >
            <USelectMenu
              v-model="form.resourceIds"
              :items="props.stackItems"
              value-key="value"
              multiple
              :placeholder="t('users.allStacks')"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('invites.validDays')">
            <UInput
              v-model.number="form.expiresInDays"
              type="number"
              min="1"
              max="30"
              class="w-full"
            />
          </UFormField>
          <UFormField
            :label="t('invites.note')"
            :help="t('invites.noteHelp')"
          >
            <UInput
              v-model="form.note"
              class="w-full"
            />
          </UFormField>
        </form>
      </template>
      <template #footer>
        <UButton
          type="submit"
          form="create-invite"
          :label="t('common.create')"
        />
      </template>
    </UModal>

    <UModal
      :open="!!created"
      :title="t('invites.createdTitle')"
      :description="t('invites.createdHint')"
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
  </section>
</template>
