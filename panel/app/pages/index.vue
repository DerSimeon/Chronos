<script setup lang="ts">
const { data: ping, refresh, status } = await useFetch('/api/v1/node/ping')
const { data: me } = await useFetch('/api/v1/me')
</script>

<template>
  <UDashboardPanel id="overview">
    <template #header>
      <UDashboardNavbar title="Overview" />
    </template>

    <template #body>
      <div class="grid gap-4 md:grid-cols-2">
        <UCard>
          <template #header>
            <div class="flex items-center justify-between">
              <span class="font-medium">Node: local</span>
              <UButton
                icon="i-lucide-refresh-cw"
                color="neutral"
                variant="ghost"
                size="sm"
                :loading="status === 'pending'"
                aria-label="Refresh"
                @click="() => refresh()"
              />
            </div>
          </template>
          <div class="flex items-center gap-3">
            <UBadge
              v-if="ping?.ok"
              color="success"
              variant="subtle"
              icon="i-lucide-circle-check"
            >
              Docker OK
            </UBadge>
            <UBadge
              v-else
              color="error"
              variant="subtle"
              icon="i-lucide-circle-x"
            >
              Docker unreachable
            </UBadge>
            <span
              v-if="ping?.ok"
              class="text-sm text-muted"
            >Engine {{ ping.version }} · API {{ ping.apiVersion }}</span>
            <span
              v-else
              class="text-sm text-muted"
            >{{ ping?.error }}</span>
          </div>
        </UCard>

        <UCard>
          <template #header>
            <span class="font-medium">Signed in as</span>
          </template>
          <p class="font-medium">
            {{ me?.name }} <span class="text-muted">({{ me?.role }})</span>
          </p>
          <p class="mt-1 text-sm text-muted">
            {{ me?.scopes.length }} scopes
          </p>
        </UCard>
      </div>
    </template>
  </UDashboardPanel>
</template>
