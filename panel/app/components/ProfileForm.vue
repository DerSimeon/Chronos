<script setup lang="ts">
/** Display name + UI language. Saving updates the session, so the language switches right away. */
const props = defineProps<{ displayName: string | null, locale: string | null, submitLabel?: string }>()
const emit = defineEmits<{ saved: [] }>()
const { t, locale: current, locales } = useI18n()
const { fetch: refreshSession } = useUserSession()
const toast = useToast()

const form = reactive({ displayName: props.displayName ?? '', locale: (props.locale ?? current.value) as typeof current.value })
const saving = ref(false)
async function save() {
  saving.value = true
  try {
    await $fetch('/api/v1/account/profile', { method: 'PUT', body: form })
    await refreshSession()
    emit('saved')
  } catch (e) {
    toast.add({ title: t('profile.saveFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form
    class="space-y-4"
    @submit.prevent="save"
  >
    <UFormField
      :label="t('profile.displayName')"
      :help="t('profile.displayNameHelp')"
      required
    >
      <UInput
        v-model="form.displayName"
        maxlength="60"
        autocomplete="nickname"
        class="w-full"
      />
    </UFormField>
    <UFormField
      :label="t('profile.language')"
      required
    >
      <URadioGroup
        v-model="form.locale"
        orientation="horizontal"
        :items="locales.map(l => ({ label: l.name ?? l.code, value: l.code }))"
      />
    </UFormField>
    <UButton
      type="submit"
      :label="submitLabel ?? t('common.save')"
      :loading="saving"
      :disabled="!form.displayName.trim()"
    />
  </form>
</template>
