<script setup lang="ts">
/** The read-only role and database agents may query on this stack (MCP query_database); nothing set = queries off. */
interface Access { role: string, database: string }
const props = defineProps<{ stackId: string, access: Access | null, databases: string[], canEdit: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()
const toast = useToast()

const form = reactive({ role: props.access?.role ?? '', database: props.access?.database })
const busy = ref(false)
async function save(access: Access | null) {
  busy.value = true
  try {
    await $fetch(`/api/v1/stacks/${props.stackId}/pg/query-access`, { method: 'PUT', body: { access } })
    toast.add({ title: t(access ? 'db.querySaved' : 'db.queryOff'), color: 'success' })
    if (!access) Object.assign(form, { role: '', database: undefined })
    emit('changed')
  } catch (e) {
    toast.add({ title: t('db.queryFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div>
    <p class="label-caps mt-5 mb-2">
      {{ t('db.query') }}
    </p>
    <p
      v-if="access"
      class="text-sm text-muted"
    >
      <i18n-t
        keypath="db.queryOn"
        tag="span"
      >
        <template #role>
          <span class="font-mono text-highlighted">{{ access.role }}</span>
        </template>
        <template #database>
          <span class="font-mono text-highlighted">{{ access.database }}</span>
        </template>
      </i18n-t>
    </p>
    <p
      v-else
      class="text-sm text-muted"
    >
      {{ t('db.queryNone') }}
    </p>
    <form
      v-if="canEdit"
      class="mt-3 flex flex-wrap items-end gap-2"
      @submit.prevent="save({ role: form.role.trim(), database: form.database! })"
    >
      <UFormField :label="t('db.queryRole')">
        <UInput
          v-model="form.role"
          class="w-44 font-mono"
        />
      </UFormField>
      <UFormField :label="t('db.queryDatabase')">
        <USelect
          v-model="form.database"
          :items="databases"
          class="w-44 font-mono"
        />
      </UFormField>
      <UButton
        type="submit"
        :loading="busy"
        :disabled="!form.role.trim() || !form.database"
      >
        {{ t('common.save') }}
      </UButton>
      <UButton
        v-if="access"
        color="neutral"
        variant="ghost"
        :disabled="busy"
        @click="save(null)"
      >
        {{ t('db.queryDisable') }}
      </UButton>
    </form>
    <p class="mt-2 text-xs text-muted">
      {{ t('db.queryHint') }}
    </p>
  </div>
</template>
