<script setup lang="ts">
/** Form for a template's variables. Secrets left empty keep their stored value (or are generated). */
const props = defineProps<{ template: Template, issues?: LintIssue[], editing?: boolean }>()
const values = defineModel<TemplateValues>({ required: true })
const errorFor = (key: string) => props.issues?.find(i => i.path === key)?.message

function help(v: TemplateVariable) {
  if (v.type === 'secret') return props.editing ? 'Leave empty to keep the current value.' : v.generate ? 'Leave empty to generate one.' : v.description
  return v.description
}
</script>

<template>
  <div class="grid gap-4 sm:grid-cols-2">
    <UFormField
      v-for="v in template.variables"
      :key="v.key"
      :label="v.type === 'boolean' ? undefined : v.label"
      :help="help(v)"
      :error="errorFor(v.key)"
      :required="v.required"
      :class="v.type === 'boolean' ? 'sm:col-span-2' : ''"
    >
      <UCheckbox
        v-if="v.type === 'boolean'"
        v-model="values[v.key] as boolean"
        :label="v.label"
      />
      <USelect
        v-else-if="v.type === 'select'"
        v-model="values[v.key] as string"
        :items="v.options ?? []"
        class="w-full"
      />
      <UInput
        v-else
        v-model="values[v.key] as string"
        :type="v.type === 'secret' ? 'password' : v.type === 'number' || v.type === 'port' ? 'number' : 'text'"
        :min="v.type === 'port' ? 1 : v.min"
        :max="v.type === 'port' ? 65535 : v.max"
        :placeholder="v.type === 'port' && v.default !== undefined ? `${v.default} (or next free)` : undefined"
        :autocomplete="v.type === 'secret' ? 'new-password' : 'off'"
        class="w-full"
      />
    </UFormField>
  </div>
</template>
