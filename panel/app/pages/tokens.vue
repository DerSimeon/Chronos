<script setup lang="ts">
const { user } = useUserSession()
const { t } = useI18n()
const allowed = computed(() => user.value ? (user.value.scopes ?? []).filter(isScope) : [])
const manager = useTemplateRef('manager')
</script>

<template>
  <UDashboardPanel id="tokens">
    <template #header>
      <UDashboardNavbar :title="t('nav.access')">
        <template #right>
          <UButton
            icon="i-lucide-plus"
            :label="t('tokens.new')"
            size="sm"
            @click="manager?.openCreate()"
          />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <AccessTabs />
      <p class="max-w-3xl text-xs text-muted">
        {{ t('tokens.intro') }}
      </p>
      <TokenManager
        ref="manager"
        endpoint="/api/v1/tokens"
        :allowed-scopes="allowed"
      />
      <AgentGrants class="mt-6" />
    </template>
  </UDashboardPanel>
</template>
