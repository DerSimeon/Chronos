<script setup lang="ts">
/** Postgres logins (own schema, own or taken-over database, schemas in a database) of a database stack, optionally handed to another stack as secret env. */
const props = defineProps<{ stack: Stack }>()
const { t } = useI18n()
const { can } = useScopes()
const toast = useToast()
const { rows } = useFleet()

interface PgObject { name: string, owner: string, droppable: boolean }
interface Login { name: string, mode: 'schema' | 'database' | 'schemas' | 'other', database: string, targets: { id: string, slug: string, name: string, envName: string }[] }
interface PgBase { available: true, database: string, superuser: string, queryAccess: { role: string, database: string } | null }
type PgInfo = { available: false } | (PgBase & { running: false })
  | PgBase & { running: true, databases: (PgObject & { sizeBytes: number })[], schemas: PgObject[], logins: Login[] }

const { data, refresh } = useFetch<PgInfo>(`/api/v1/stacks/${props.stack.id}/pg`, { key: `pg-${props.stack.id}` })
const info = computed(() => data.value?.available && data.value.running ? data.value : null)
const canEdit = computed(() => can('stack:edit') && can('database:write'))
const canHandOff = computed(() => can('stack:secrets') && can('network:write'))
const targets = computed(() => rows.value.filter(r => r.stack.id !== props.stack.id).map(r => ({ label: r.stack.name, value: r.stack.id })))

const form = reactive({ name: '', mode: 'schema' as 'schema' | 'database' | 'schemas', adopt: false, database: undefined as string | undefined, schemas: '', targetStackId: undefined as string | undefined, envName: 'DATABASE_URL' })
const modes = computed(() => [{ label: t('db.modeSchema'), value: 'schema' }, { label: t('db.modeDatabase'), value: 'database' }, { label: t('db.modeSchemas'), value: 'schemas' }])
/** Databases a schemas login can go into (the server checks again). */
const schemaHosts = computed(() => (info.value?.databases ?? []).filter(d => d.name !== 'postgres').map(d => ({ label: d.name, value: d.name })))
/** The typed name matches a superuser-owned database other than the main one: offer to take it over. */
const canAdopt = computed(() => {
  const i = info.value
  const n = form.name.trim()
  return !!i && form.mode === 'database' && n !== i.database && n !== 'postgres' && i.databases.some(d => d.name === n && d.owner === i.superuser)
})
watch(canAdopt, (v) => {
  if (!v) form.adopt = false
})
const schemaList = computed(() => form.schemas.split(',').map(x => x.trim()).filter(Boolean))
const busy = ref(false)
const shownPassword = ref<{ name: string, password: string } | null>(null)

async function create() {
  busy.value = true
  try {
    const r = await $fetch<{ name: string, password?: string, redeploy: string[] }>(`/api/v1/stacks/${props.stack.id}/pg/logins`, {
      method: 'POST',
      body: {
        name: form.name.trim(),
        mode: form.mode,
        ...(form.mode === 'database' && form.adopt ? { adopt: true } : {}),
        ...(form.mode === 'schemas' ? { database: form.database, schemas: schemaList.value } : {}),
        ...(form.targetStackId ? { targetStackId: form.targetStackId, envName: form.envName.trim() } : {})
      }
    })
    shownPassword.value = r.password ? { name: r.name, password: r.password } : null
    toast.add({ title: t('db.created', { name: r.name }), description: r.redeploy.length ? t('db.redeployHint', { stacks: r.redeploy.join(', ') }) : undefined, color: 'success' })
    Object.assign(form, { name: '', adopt: false, schemas: '', targetStackId: undefined, envName: 'DATABASE_URL' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('db.createFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    busy.value = false
  }
}

const isGone = (e: unknown) => (e as { statusCode?: number }).statusCode === 404
const deleting = ref<Login | null>(null)
const confirmName = ref('')
const dropData = ref(false)
async function remove() {
  const l = deleting.value
  if (!l) return
  try {
    await $fetch(`/api/v1/stacks/${props.stack.id}/pg/logins/${l.name}`, { method: 'DELETE', query: dropData.value ? { dropData: '1' } : undefined })
    toast.add({ title: t('db.deleted', { name: l.name }), color: 'success' })
    deleting.value = null
    await refresh()
  } catch (e) {
    toast.add({ title: t('db.deleteFailed'), description: errorMessage(e), color: 'error' })
    // The login may be gone even on an error (a failed data drop runs after it), or already gone (404): show what is there now.
    await refresh()
    if (isGone(e) || !info.value?.logins.some(x => x.name === l.name)) deleting.value = null
  }
}
watch(deleting, () => {
  confirmName.value = ''
  dropData.value = false
})

/** Databases and schemas no Chronos login owns (the server's dropIssue decides; the flags come from GET /pg). */
const dropping = ref<{ kind: 'database' | 'schema', name: string } | null>(null)
const confirmDrop = ref('')
watch(dropping, () => (confirmDrop.value = ''))
async function drop() {
  const d = dropping.value
  if (!d) return
  try {
    await $fetch(`/api/v1/stacks/${props.stack.id}/pg/${d.kind}s/${encodeURIComponent(d.name)}`, { method: 'DELETE' })
    toast.add({ title: t('db.dropped', { name: d.name }), color: 'success' })
    dropping.value = null
    await refresh()
  } catch (e) {
    toast.add({ title: t('db.dropFailed', { name: d.name }), description: errorMessage(e), color: 'error' })
    if (isGone(e)) dropping.value = null
    await refresh()
  }
}

const copy = (s: string) => navigator.clipboard.writeText(s)
</script>

<template>
  <DeckPanel
    v-if="data?.available"
    :title="t('db.panelTitle')"
  >
    <p
      v-if="!info"
      class="text-sm text-muted"
    >
      {{ t('db.notRunning') }}
    </p>
    <template v-else>
      <p class="label-caps mb-2">
        {{ t('db.logins') }}
      </p>
      <p
        v-if="!info.logins.length"
        class="text-sm text-muted"
      >
        {{ t('db.noLogins') }}
      </p>
      <div
        v-for="l in info.logins"
        :key="l.name"
        class="flex flex-wrap items-center gap-3 border-b border-default py-2 text-sm last:border-b-0"
      >
        <span class="w-40 font-mono text-highlighted">{{ l.name }}</span>
        <span class="w-52 text-muted">{{ t(`db.mode_${l.mode}`) }}</span>
        <span class="font-mono text-toned">{{ l.database }}</span>
        <span
          v-for="tg in l.targets"
          :key="tg.id"
          class="font-mono text-xs text-muted"
        >→ {{ tg.slug }} ({{ tg.envName }})</span>
        <UButton
          v-if="canEdit && l.mode !== 'other'"
          icon="i-lucide-trash-2"
          color="neutral"
          variant="ghost"
          size="xs"
          class="ms-auto"
          :aria-label="t('db.delete', { name: l.name })"
          @click="deleting = l"
        />
      </div>

      <UAlert
        v-if="shownPassword"
        class="mt-3"
        color="warning"
        variant="subtle"
        :title="t('db.passwordOnce', { name: shownPassword.name })"
        :close="true"
        @update:open="shownPassword = null"
      >
        <template #description>
          <div class="flex items-center gap-2">
            <code class="font-mono break-all">{{ shownPassword.password }}</code>
            <UButton
              icon="i-lucide-copy"
              size="xs"
              color="neutral"
              variant="outline"
              :aria-label="t('db.copy')"
              @click="copy(shownPassword.password)"
            />
          </div>
        </template>
      </UAlert>

      <form
        v-if="canEdit"
        class="mt-4 flex flex-wrap items-end gap-2"
        @submit.prevent="create"
      >
        <UFormField :label="t('db.name')">
          <UInput
            v-model="form.name"
            class="w-44 font-mono"
            placeholder="app1"
          />
        </UFormField>
        <UFormField :label="t('db.mode')">
          <USelect
            v-model="form.mode"
            :items="modes"
            class="w-64"
          />
        </UFormField>
        <template v-if="form.mode === 'schemas'">
          <UFormField :label="t('db.inDatabase')">
            <USelect
              v-model="form.database"
              :items="schemaHosts"
              class="w-44 font-mono"
            />
          </UFormField>
          <UFormField :label="t('db.schemaNames')">
            <UInput
              v-model="form.schemas"
              class="w-56 font-mono"
              placeholder="bridge, discord"
            />
          </UFormField>
        </template>
        <UCheckbox
          v-if="canAdopt"
          v-model="form.adopt"
          class="mb-2"
          :label="t('db.adopt', { name: form.name.trim() })"
        />
        <UFormField
          v-if="canHandOff"
          :label="t('db.target')"
        >
          <USelect
            v-model="form.targetStackId"
            :items="targets"
            :placeholder="t('db.noTarget')"
            class="w-60"
          />
        </UFormField>
        <UFormField
          v-if="form.targetStackId"
          :label="t('db.envName')"
        >
          <UInput
            v-model="form.envName"
            class="w-44 font-mono"
          />
        </UFormField>
        <UButton
          type="submit"
          :loading="busy"
          :disabled="!form.name.trim() || (form.mode === 'schemas' && (!form.database || !schemaList.length))"
        >
          {{ t('db.create') }}
        </UButton>
        <UButton
          v-if="form.targetStackId"
          color="neutral"
          variant="ghost"
          @click="form.targetStackId = undefined"
        >
          {{ t('db.clearTarget') }}
        </UButton>
      </form>
      <p class="mt-2 text-xs text-muted">
        {{ t('db.hint', { database: info.database }) }}
      </p>

      <p class="label-caps mt-5 mb-2">
        {{ t('db.databases') }}
      </p>
      <div
        v-for="d in info.databases"
        :key="d.name"
        class="flex items-center gap-3 py-1 text-sm"
      >
        <span class="w-40 font-mono text-highlighted">{{ d.name }}</span>
        <span class="w-40 font-mono text-muted">{{ d.owner }}</span>
        <span class="font-mono text-toned">{{ shortBytes(d.sizeBytes) }}</span>
        <UButton
          v-if="canEdit && d.droppable"
          icon="i-lucide-trash-2"
          color="neutral"
          variant="ghost"
          size="xs"
          class="ms-auto"
          :aria-label="t('db.dropDatabase', { name: d.name })"
          @click="dropping = { kind: 'database', name: d.name }"
        />
      </div>

      <p class="label-caps mt-5 mb-2">
        {{ t('db.schemas', { database: info.database }) }}
      </p>
      <div
        v-for="sc in info.schemas"
        :key="sc.name"
        class="flex items-center gap-3 py-1 text-sm"
      >
        <span class="w-40 font-mono text-highlighted">{{ sc.name }}</span>
        <span class="w-40 font-mono text-muted">{{ sc.owner }}</span>
        <UButton
          v-if="canEdit && sc.droppable"
          icon="i-lucide-trash-2"
          color="neutral"
          variant="ghost"
          size="xs"
          class="ms-auto"
          :aria-label="t('db.dropSchema', { name: sc.name })"
          @click="dropping = { kind: 'schema', name: sc.name }"
        />
      </div>

      <QueryAccess
        :stack-id="stack.id"
        :access="info.queryAccess"
        :databases="info.databases.map(d => d.name)"
        :can-edit="canEdit"
        @changed="refresh()"
      />
    </template>

    <UModal
      :open="!!deleting"
      :title="t('db.deleteTitle', { name: deleting?.name ?? '' })"
      :description="t('db.deleteHint')"
      @update:open="(v) => { if (!v) deleting = null }"
    >
      <template #body>
        <UInput
          v-model="confirmName"
          class="w-full font-mono"
          :placeholder="deleting?.name"
          :aria-label="t('db.typeName')"
        />
        <UCheckbox
          v-if="deleting && deleting.mode !== 'other'"
          v-model="dropData"
          class="mt-3"
          :label="t('db.dropData')"
        />
      </template>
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
            :disabled="confirmName !== deleting?.name"
            @click="remove"
          />
        </div>
      </template>
    </UModal>

    <UModal
      :open="!!dropping"
      :title="dropping ? t(`db.dropTitle_${dropping.kind}`, { name: dropping.name }) : ''"
      :description="t('db.dropHint')"
      @update:open="(v) => { if (!v) dropping = null }"
    >
      <template #body>
        <UInput
          v-model="confirmDrop"
          class="w-full font-mono"
          :placeholder="dropping?.name"
          :aria-label="t('db.typeDropName')"
        />
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="t('common.cancel')"
            color="neutral"
            variant="ghost"
            @click="dropping = null"
          />
          <UButton
            :label="t('common.delete')"
            color="error"
            :disabled="confirmDrop !== dropping?.name"
            @click="drop"
          />
        </div>
      </template>
    </UModal>
  </DeckPanel>
</template>
