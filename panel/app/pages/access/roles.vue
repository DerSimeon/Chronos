<script setup lang="ts">
/** Permission matrix of every role. admin:users ticks cells (saved at once), adds and deletes custom roles. */
const { t } = useI18n()
const toast = useToast()
const { can } = useScopes()
const editable = computed(() => can('admin:users'))
const { data: roles, refresh } = await useFetch<RoleDto[]>('/api/v1/roles', { default: () => [] })

const groups = computed(() => {
  const by = new Map<string, Scope[]>()
  for (const s of SCOPES) by.set(s.split(':')[0]!, [...(by.get(s.split(':')[0]!) ?? []), s])
  return [...by.entries()]
})

const saving = ref<string | null>(null)
async function toggle(r: RoleDto, s: Scope, on: boolean) {
  saving.value = `${r.name}:${s}`
  try {
    const scopes = on ? withReadScopes([...r.scopes, s], can) : r.scopes.filter(x => x !== s)
    await $fetch(`/api/v1/roles/${r.name}`, { method: 'PATCH', body: { scopes } })
  } catch (e) {
    toast.add({ title: t('roles.saveFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    saving.value = null
    await refresh()
  }
}

const createOpen = ref(false)
const form = reactive({ name: '', description: '', copyFrom: 'viewer' })
async function create() {
  try {
    const scopes = roles.value.find(r => r.name === form.copyFrom)?.scopes ?? []
    await $fetch('/api/v1/roles', { method: 'POST', body: { name: form.name, description: form.description, scopes } })
    toast.add({ title: t('roles.created', { name: form.name }), color: 'success' })
    createOpen.value = false
    Object.assign(form, { name: '', description: '', copyFrom: 'viewer' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('roles.saveFailed'), description: errorMessage(e), color: 'error' })
  }
}

async function remove(r: RoleDto) {
  try {
    await $fetch(`/api/v1/roles/${r.name}`, { method: 'DELETE' })
    toast.add({ title: t('roles.deleted', { name: r.name }), color: 'success' })
    await refresh()
  } catch (e) {
    toast.add({ title: t('roles.saveFailed'), description: errorMessage(e), color: 'error' })
  }
}
const copyItems = computed(() => roles.value.map(r => ({ label: roleLabel(t, r.name), value: r.name })))
</script>

<template>
  <UDashboardPanel id="roles">
    <template #header>
      <UDashboardNavbar :title="t('nav.access')">
        <template #right>
          <UButton
            v-if="editable"
            icon="i-lucide-plus"
            :label="t('roles.new')"
            size="sm"
            @click="createOpen = true"
          />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <AccessTabs />
      <p class="max-w-3xl text-[13px] text-muted">
        {{ editable ? t('roles.introEdit') : t('roles.intro') }}
      </p>
      <div class="overflow-x-auto rounded-[10px] border border-default">
        <table class="w-full min-w-[520px] border-separate border-spacing-0 text-[13px]">
          <thead>
            <tr>
              <th class="border-b border-default px-3.5 py-2.5 text-left text-xs font-medium text-muted">
                {{ t('roles.permission') }}
              </th>
              <th
                v-for="r in roles"
                :key="r.name"
                class="w-28 border-b border-default px-3.5 py-2.5 text-center text-xs font-medium text-muted"
                :title="r.description || undefined"
              >
                <span class="inline-flex items-center gap-1">
                  {{ roleLabel(t, r.name) }}
                  <UButton
                    v-if="editable && !r.builtin"
                    icon="i-lucide-trash-2"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :disabled="r.userCount > 0"
                    :title="r.userCount ? t('roles.inUse', { n: r.userCount }) : undefined"
                    :aria-label="t('roles.delete', { name: r.name })"
                    class="hover:text-error"
                    @click="remove(r)"
                  />
                </span>
                <span class="block font-mono text-[11px] font-normal text-dimmed">{{ t('roles.users', { n: r.userCount }) }}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <template
              v-for="[group, scopes] in groups"
              :key="group"
            >
              <tr>
                <td
                  :colspan="roles.length + 1"
                  class="label-caps border-b border-muted bg-muted px-3.5 py-1.5 text-dimmed"
                >
                  {{ group }}
                </td>
              </tr>
              <tr
                v-for="s in scopes"
                :key="s"
              >
                <td class="border-b border-muted px-3.5 py-2 font-mono text-toned">
                  {{ s }}
                </td>
                <td
                  v-for="r in roles"
                  :key="r.name"
                  class="border-b border-muted px-3.5 py-2 text-center"
                >
                  <UCheckbox
                    v-if="editable && !r.locked"
                    :model-value="r.scopes.includes(s)"
                    :disabled="saving !== null || !can(s) || readScopeLocked(r.scopes, s)"
                    :aria-label="`${roleLabel(t, r.name)}: ${s}`"
                    class="inline-flex"
                    @update:model-value="(v) => toggle(r, s, v === true)"
                  />
                  <template v-else>
                    <UIcon
                      v-if="r.scopes.includes(s)"
                      name="i-lucide-check"
                      class="size-4 text-success"
                      :aria-label="t('roles.granted')"
                    />
                    <span
                      v-else
                      class="text-dimmed"
                      :aria-label="t('roles.denied')"
                    >—</span>
                  </template>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

      <UModal
        v-model:open="createOpen"
        :title="t('roles.new')"
      >
        <template #body>
          <form
            id="create-role"
            class="space-y-4"
            @submit.prevent="create"
          >
            <UFormField
              :label="t('common.name')"
              :help="t('roles.nameHelp')"
              required
            >
              <UInput
                v-model="form.name"
                class="w-full font-mono"
                placeholder="moderator"
              />
            </UFormField>
            <UFormField :label="t('roles.description')">
              <UInput
                v-model="form.description"
                class="w-full"
              />
            </UFormField>
            <UFormField
              :label="t('roles.copyFrom')"
              :help="t('roles.copyHelp')"
            >
              <USelect
                v-model="form.copyFrom"
                :items="copyItems"
                class="w-full"
              />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <UButton
            type="submit"
            form="create-role"
            :label="t('common.create')"
            :disabled="!/^[a-z][a-z0-9-]{1,31}$/.test(form.name)"
          />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
