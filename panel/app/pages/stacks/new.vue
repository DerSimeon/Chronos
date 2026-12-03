<script setup lang="ts">
const toast = useToast()
const { data: templates } = await useFetch<Template[]>('/api/v1/templates', { default: () => [] })

/** null = raw compose */
const template = ref<Template | null>(null)
const values = ref<TemplateValues>({})
function pick(t: Template | null) {
  template.value = t
  values.value = t ? templateValues(t) : {}
  issues.value = []
  if (t && !form.name) form.name = t.name
}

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
    const body = template.value
      ? { name: form.name, template: template.value.slug, values: values.value }
      : { name: form.name, compose: form.compose, vars: varsPayload(form.vars) }
    const stack = await $fetch<Stack>('/api/v1/stacks', { method: 'POST', body })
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
        <UFormField label="Start from">
          <div class="grid gap-2 sm:grid-cols-3">
            <button
              v-for="t in [...templates, null]"
              :key="t?.slug ?? 'raw'"
              type="button"
              class="flex items-start gap-3 rounded-md border p-3 text-start transition-colors"
              :class="template?.slug === t?.slug ? 'border-primary bg-primary/5' : 'border-default hover:bg-elevated'"
              @click="pick(t)"
            >
              <UIcon
                :name="t?.icon ?? 'i-lucide-file-code'"
                class="mt-0.5 size-5 shrink-0"
              />
              <span>
                <span class="block font-medium">{{ t?.name ?? 'Raw compose' }}</span>
                <span class="block text-xs text-muted">{{ t?.description ?? 'Paste your own compose.yml.' }}</span>
              </span>
            </button>
          </div>
        </UFormField>

        <UFormField
          label="Name"
          required
          help="The Docker project name is derived from it and cannot change later."
        >
          <UInput
            v-model="form.name"
            class="w-full"
          />
        </UFormField>

        <TemplateForm
          v-if="template"
          v-model="values"
          :template="template"
          :issues="issues"
        />
        <template v-else>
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
        </template>
        <LintIssues :issues="template ? issues.filter(i => !template!.variables.some(v => v.key === i.path)) : issues" />
        <UButton
          type="submit"
          label="Create stack"
          :loading="saving"
          :disabled="!form.name || (!template && !form.compose)"
        />
      </form>
    </template>
  </UDashboardPanel>
</template>
