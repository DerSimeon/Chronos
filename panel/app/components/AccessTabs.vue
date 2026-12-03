<script setup lang="ts">
/** Tab bar shared by the Access pages: users, roles, API tokens, service accounts. */
const { t } = useI18n()
const { can } = useScopes()
const items = computed(() => [
  ...(can('admin:users') ? [{ label: t('nav.users'), to: '/users' }] : []),
  { label: t('nav.roles'), to: '/access/roles' },
  { label: t('nav.tokens'), to: '/tokens' },
  ...(can('admin:tokens') ? [{ label: t('nav.serviceAccounts'), to: '/service-accounts' }] : [])
])
</script>

<template>
  <UNavigationMenu
    :items="items"
    highlight
    class="-mt-1 border-b border-default"
    :ui="{ link: 'text-[14px] font-medium px-3 py-3' }"
  />
</template>
