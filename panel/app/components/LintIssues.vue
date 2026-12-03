<script setup lang="ts">
defineProps<{ issues: LintIssue[] }>()
const { t } = useI18n()
</script>

<template>
  <UAlert
    v-if="issues.length"
    color="error"
    icon="i-lucide-shield-alert"
    :title="t('lint.title')"
  >
    <template #description>
      <ul class="mt-1 space-y-1">
        <li
          v-for="(i, n) in issues"
          :key="n"
        >
          <code
            v-if="i.path"
            class="font-semibold"
          >{{ i.path }}</code>
          <span class="whitespace-pre-wrap">{{ i.path ? ': ' : '' }}{{ i.message }}</span>
        </li>
      </ul>
    </template>
  </UAlert>
</template>
