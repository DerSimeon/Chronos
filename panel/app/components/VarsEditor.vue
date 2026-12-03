<script setup lang="ts">
const vars = defineModel<StackVar[]>({ required: true })

function add() {
  vars.value.push({ key: '', value: '', secret: false })
}
</script>

<template>
  <div class="space-y-2">
    <p class="text-sm text-muted">
      Used as <code>${NAME}</code> in the compose file. Secret values are encrypted and never shown again.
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
        :placeholder="v.value === null ? '•••••• unchanged' : 'value'"
        class="flex-1 font-mono"
        autocomplete="off"
        @update:model-value="(val) => (v.value = String(val))"
      />
      <USwitch
        v-model="v.secret"
        label="Secret"
        :disabled="v.value === null"
      />
      <UButton
        icon="i-lucide-trash-2"
        color="neutral"
        variant="ghost"
        aria-label="Remove variable"
        @click="vars.splice(i, 1)"
      />
    </div>
    <UButton
      icon="i-lucide-plus"
      label="Add variable"
      color="neutral"
      variant="outline"
      size="sm"
      @click="add"
    />
  </div>
</template>
