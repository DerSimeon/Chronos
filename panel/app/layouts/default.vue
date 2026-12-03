<script setup lang="ts">
import type { NavigationMenuItem } from '@nuxt/ui'

const { user, clear } = useUserSession()

const items = computed<NavigationMenuItem[]>(() => {
  const nav: NavigationMenuItem[] = [
    { label: 'Overview', icon: 'i-lucide-house', to: '/' },
    { label: 'Stacks', icon: 'i-lucide-layers', to: '/stacks' },
    { label: 'API tokens', icon: 'i-lucide-key-round', to: '/tokens' },
    { label: 'Account', icon: 'i-lucide-user-cog', to: '/account' }
  ]
  if (user.value?.role === 'admin') {
    nav.push(
      { label: 'Users', icon: 'i-lucide-users', to: '/users' },
      { label: 'Service accounts', icon: 'i-lucide-bot', to: '/service-accounts' },
      { label: 'Audit log', icon: 'i-lucide-scroll-text', to: '/audit' }
    )
  }
  return nav
})

async function logout() {
  await $fetch('/api/v1/auth/logout', { method: 'POST' })
  await clear()
  await navigateTo('/login')
}
</script>

<template>
  <UDashboardGroup>
    <UDashboardSidebar collapsible>
      <template #header="{ collapsed }">
        <div class="flex items-center gap-2 px-1">
          <UIcon
            name="i-lucide-hourglass"
            class="size-5 text-primary"
          />
          <span
            v-if="!collapsed"
            class="font-semibold"
          >Chronos</span>
        </div>
      </template>

      <template #default="{ collapsed }">
        <UNavigationMenu
          :items="items"
          :collapsed="collapsed"
          orientation="vertical"
        />
      </template>

      <template #footer="{ collapsed }">
        <div class="flex w-full items-center gap-2">
          <UAvatar
            :alt="user?.username"
            size="sm"
          />
          <div
            v-if="!collapsed"
            class="min-w-0 flex-1"
          >
            <p class="truncate text-sm font-medium">
              {{ user?.username }}
            </p>
            <p class="text-xs text-muted">
              {{ user?.role }}
            </p>
          </div>
          <UColorModeButton
            v-if="!collapsed"
            size="sm"
          />
          <UButton
            icon="i-lucide-log-out"
            color="neutral"
            variant="ghost"
            size="sm"
            aria-label="Log out"
            @click="logout"
          />
        </div>
      </template>
    </UDashboardSidebar>

    <slot />
  </UDashboardGroup>
</template>
