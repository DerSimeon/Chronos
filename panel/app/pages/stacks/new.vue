<script setup lang="ts">
const toast = useToast()
const form = reactive({
  name: '',
  compose: 'services:\n  app:\n    image: nginx:alpine\n    ports:\n      - "${PORT}:80"\n    volumes:\n      - ./volumes/app:/usr/share/nginx/html:ro\n',
  vars: [{ key: 'PORT', value: '8080', secret: false }] as StackVar[]
})
const issues = ref<LintIssue[]>([])
const saving = ref(false)

async function create() {
  saving.value = true
  issues.value = []
  try {
    const stack = await $fetch<Stack>('/api/v1/stacks', {
      method: 'POST',
      body: { name: form.name, compose: form.compose, vars: varsPayload(form.vars) }
    })
    await navigateTo(`/stacks/${stack.id}`)
  } catch (e) {
    issues.value = lintIssues(e)
    if (!issues.value.length) toast.add({ title: 'Could not create stack', description: errorMessage(e), color: 'error' })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UDashboardPanel id="stack-new">
    <template #header>
      <UDashboardNavbar title="New stack">
        <template #leading>
          <UButton
            icon="i-lucide-arrow-left"
            color="neutral"
            variant="ghost"
            to="/stacks"
            aria-label="Back"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <form
        class="max-w-4xl space-y-6"
        @submit.prevent="create"
      >
        <UFormField
          label="Name"
          required
          help="The Docker project name is derived from it and cannot change later."
        >
          <UInput
            v-model="form.name"
            class="w-full"
            placeholder="OpenObserve"
          />
        </UFormField>
        <UFormField
          label="compose.yml"
          required
          help="Bind mounts must be relative (./volumes/...). They resolve inside the stack's directory."
        >
          <UTextarea
            v-model="form.compose"
            :rows="18"
            autoresize
            class="w-full font-mono"
            spellcheck="false"
          />
        </UFormField>
        <UFormField label="Variables">
          <VarsEditor v-model="form.vars" />
        </UFormField>
        <LintIssues :issues="issues" />
        <UButton
          type="submit"
          label="Create stack"
          :loading="saving"
          :disabled="!form.name || !form.compose"
        />
      </form>
    </template>
  </UDashboardPanel>
</template>
