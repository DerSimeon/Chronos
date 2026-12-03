<script setup lang="ts">
const { user, clear } = useUserSession()
const { t } = useI18n()
const { can } = useScopes()
const route = useRoute()

interface NavItem { label: string, icon: string, to: string }
const groups = computed(() => {
  const g: { title: string, items: NavItem[] }[] = [
    { title: t('nav.ops'), items: [
      { label: t('nav.overview'), icon: 'i-lucide-gauge', to: '/' },
      { label: t('nav.stacks'), icon: 'i-lucide-layers', to: '/stacks' }
    ] },
    { title: t('nav.access'), items: [
      ...(can('admin:users') ? [{ label: t('nav.users'), icon: 'i-lucide-users', to: '/users' }, { label: t('nav.serviceAccounts'), icon: 'i-lucide-bot', to: '/service-accounts' }] : []),
      { label: t('nav.tokens'), icon: 'i-lucide-key-round', to: '/tokens' },
      { label: t('nav.account'), icon: 'i-lucide-user-cog', to: '/account' }
    ] }
  ]
  if (can('admin:audit')) g.push({ title: t('nav.record'), items: [{ label: t('nav.audit'), icon: 'i-lucide-scroll-text', to: '/audit' }] })
  return g
})
const active = (to: string) => (to === '/' ? route.path === '/' : route.path.startsWith(to))

async function logout() {
  await $fetch('/api/v1/auth/logout', { method: 'POST' })
  await clear()
  await navigateTo('/login')
}
</script>

<template>
  <div class="flex h-dvh flex-col">
    <SystemBar />
    <UDashboardGroup class="relative inset-auto min-h-0 flex-1">
      <UDashboardSidebar
        collapsible
        :ui="{ root: 'bg-muted min-h-0', body: 'px-0 py-3 gap-4', footer: 'border-t border-default px-3 py-2' }"
      >
        <template #default="{ collapsed }">
          <nav
            v-for="g in groups"
            :key="g.title"
            :aria-label="g.title"
          >
            <p
              v-if="!collapsed"
              class="mb-1 px-4 label-caps text-dimmed"
            >
              {{ g.title }}
            </p>
            <NuxtLink
              v-for="i in g.items"
              :key="i.to"
              :to="i.to"
              :title="collapsed ? i.label : undefined"
              class="relative flex h-8 items-center gap-2.5 px-4 text-[13px] outline-none hover:bg-elevated hover:text-highlighted focus-visible:bg-elevated focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
              :class="active(i.to) ? 'bg-elevated text-highlighted before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:bg-primary' : 'text-toned'"
            >
              <UIcon
                :name="i.icon"
                class="size-4 shrink-0"
                :class="active(i.to) ? 'text-primary' : 'text-muted'"
              />
              <span v-if="!collapsed">{{ i.label }}</span>
            </NuxtLink>
          </nav>
        </template>

        <template #footer="{ collapsed }">
          <div class="flex w-full items-center gap-1">
            <div
              v-if="!collapsed"
              class="min-w-0 flex-1 leading-tight"
            >
              <p
                class="truncate text-xs text-highlighted"
                :title="user?.username"
              >
                {{ user?.displayName || user?.username }}
              </p>
              <p class="label-caps text-dimmed">
                {{ user?.role ? t(`role.${user.role}`) : '' }}
              </p>
            </div>
            <UButton
              icon="i-lucide-log-out"
              color="neutral"
              variant="ghost"
              size="xs"
              :aria-label="t('nav.logout')"
              @click="logout"
            />
          </div>
        </template>
      </UDashboardSidebar>

      <slot />
    </UDashboardGroup>
  </div>
</template>
