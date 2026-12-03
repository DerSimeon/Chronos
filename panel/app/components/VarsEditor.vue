<script setup lang="ts">
const { t } = useI18n()
const vars = defineModel<StackVar[]>({ required: true })

function add() {
  vars.value.push({ key: '', value: '', secret: false })
}
</script>

<template>
  <div class="space-y-2">
    <p class="text-sm text-muted">
      <i18n-t
        keypath="vars.help"
        scope="global"
      >
        <template #code>
          <code>${NAME}</code>
        </template>
      </i18n-t>
    </p>
    <div
      v-for="(v, i) in vars"
      :key="i"
      class="flex items-center gap-2"
    >
      <UInput
        v-model="v.key"
        placeholder="NAME"
        class="w-56 font-mono"
      />
      <UInput
        :model-value="v.value ?? ''"
        :type="v.secret ? 'password' : 'text'"
        :placeholder="v.value === null ? t('vars.unchanged') : t('vars.value')"
        class="flex-1 font-mono"
        autocomplete="off"
        @update:model-value="(val) => (v.value = String(val))"
      />
      <USwitch
        v-model="v.secret"
        :label="t('vars.secret')"
        :disabled="v.value === null"
      />
      <UButton
        icon="i-lucide-trash-2"
        color="neutral"
        variant="ghost"
        :aria-label="t('vars.remove')"
        @click="vars.splice(i, 1)"
      />
    </div>
    <UButton
      icon="i-lucide-plus"
      :label="t('vars.add')"
      color="neutral"
      variant="outline"
      size="sm"
      @click="add"
    />
  </div>
</template>
