<script setup lang="ts">
interface ServiceAccount { id: string, name: string, description: string, disabledAt: string | null }

const route = useRoute()
const toast = useToast()
const id = route.params.id as string
const { data: sa, refresh } = await useFetch<ServiceAccount>(`/api/v1/service-accounts/${id}`)

async function toggleDisabled() {
  try {
    await $fetch(`/api/v1/service-accounts/${id}`, { method: 'PATCH', body: { disabled: !sa.value?.disabledAt } })
    await refresh()
  } catch (e) {
    toast.add({ title: 'Failed', description: errorMessage(e), color: 'error' })
  }
}
</script>

<template>
  <UDashboardPanel id="service-account">
    <template #header>
      <UDashboardNavbar :title="sa ? `Service account: ${sa.name}` : 'Service account'">
        <template #leading>
          <UButton
            icon="i-lucide-arrow-left"
            color="neutral"
            variant="ghost"
            to="/service-accounts"
            aria-label="Back"
          />
        </template>
        <template #right>
          <UButton
            v-if="sa"
            :label="sa.disabledAt ? 'Enable' : 'Disable'"
            color="neutral"
            variant="outline"
            @click="toggleDisabled"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <UAlert
        v-if="sa?.disabledAt"
        color="warning"
        icon="i-lucide-ban"
        title="Disabled"
        description="All tokens of this account are rejected while it is disabled."
      />
      <p
        v-if="sa?.description"
        class="text-sm text-muted"
      >
        {{ sa.description }}
      </p>
      <TokenManager
        :endpoint="`/api/v1/service-accounts/${id}/tokens`"
        :allowed-scopes="SCOPES"
      />
    </template>
  </UDashboardPanel>
</template>
