<script setup lang="ts">
const { user } = useUserSession()
const allowed = computed(() => user.value ? ROLE_SCOPES[user.value.role] : [])
</script>

<template>
  <UDashboardPanel id="tokens">
    <template #header>
      <UDashboardNavbar title="My API tokens" />
    </template>
    <template #body>
      <p class="text-sm text-muted">
        Personal tokens act as you, limited to the selected scopes and never more than your role allows.
        For CI or automation, prefer a service account.
      </p>
      <TokenManager
        endpoint="/api/v1/tokens"
        :allowed-scopes="allowed"
      />
    </template>
  </UDashboardPanel>
</template>
