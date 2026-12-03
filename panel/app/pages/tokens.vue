<script setup lang="ts">
const { user } = useUserSession()
const allowed = computed(() => user.value ? ROLE_SCOPES[user.value.role] : [])
const manager = useTemplateRef('manager')
</script>

<template>
  <UDashboardPanel id="tokens">
    <template #header>
      <UDashboardNavbar title="My API tokens">
        <template #right>
          <UButton
            icon="i-lucide-plus"
            label="New token"
            size="sm"
            @click="manager?.openCreate()"
          />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <p class="max-w-3xl text-xs text-muted">
        Personal tokens act as you, limited to the selected scopes and never more than your role allows.
        They also work as the SFTP password. For CI or automation, prefer a service account.
      </p>
      <TokenManager
        ref="manager"
        endpoint="/api/v1/tokens"
        :allowed-scopes="allowed"
      />
    </template>
  </UDashboardPanel>
</template>
