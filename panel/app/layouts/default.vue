<script setup lang="ts">
/**
 * App shell: icon rail on the left (sections, account menu), top bar with breadcrumbs and
 * caution/fault pills, page content on the right. Pages render their own title row (UDashboardNavbar).
 */
const { user, clear, fetch: refreshSession } = useUserSession()
const { t, locale, locales } = useI18n()
const { can } = useScopes()
const route = useRoute()
const { rows, counts } = useFleet()
// Stack name for the breadcrumb, from the fleet list the layout already loads.
const stackCrumb = computed(() => rows.value.find(r => r.stack.id === route.params.id)?.stack.name ?? null)

interface RailItem { label: string, icon: string, to: string, match: string[] }
const rail = computed<RailItem[]>(() => [
  { label: t('nav.overview'), icon: 'i-lucide-layout-dashboard', to: '/', match: [] },
  { label: t('nav.stacks'), icon: 'i-lucide-layers', to: '/stacks', match: ['/stacks'] },
  ...(can('schedule:read') ? [{ label: t('nav.schedules'), icon: 'i-lucide-calendar-clock', to: '/schedules', match: ['/schedules'] }] : []),
  ...(can('backup:read') ? [{ label: t('nav.backups'), icon: 'i-lucide-archive', to: '/backups', match: ['/backups'] }] : []),
  ...(can('network:read') ? [{ label: t('nav.networks'), icon: 'i-lucide-network', to: '/networks', match: ['/networks'] }] : []),
  ...(can('mc:read') ? [{ label: t('nav.minecraft'), icon: 'i-lucide-pickaxe', to: '/minecraft', match: ['/minecraft'] }] : []),
  { label: t('nav.access'), icon: 'i-lucide-shield', to: can('admin:users') ? '/users' : '/tokens', match: ['/users', '/tokens', '/service-accounts', '/access'] },
  ...(can('admin:audit') ? [{ label: t('nav.audit'), icon: 'i-lucide-scroll-text', to: '/audit', match: ['/audit'] }] : [])
])
const current = computed(() => rail.value.find(r => (r.match.length ? r.match.some(m => route.path.startsWith(m)) : route.path === '/')))

const crumbs = computed(() => {
  const c: { label: string, to?: string, mono?: boolean }[] = [{ label: t('nav.node'), to: '/', mono: true }]
  if (route.path === '/account') c.push({ label: t('nav.account') })
  else if (current.value && current.value.to !== '/') c.push({ label: current.value.label, to: current.value.to })
  if (route.path === '/stacks/new') c.push({ label: t('nav.newStack') })
  else if (route.path.startsWith('/stacks/') && stackCrumb.value) c.push({ label: stackCrumb.value, mono: true })
  return c
})

const initials = computed(() => (user.value?.displayName || user.value?.username || '?').split(/[\s._-]+/).map(p => p[0]).join('').slice(0, 2).toUpperCase())
const menuOpen = ref(false)
const otherLocale = computed(() => locales.value.find(l => l.code !== locale.value))

async function switchLanguage() {
  if (!otherLocale.value) return
  await $fetch('/api/v1/account/profile', { method: 'PUT', body: { displayName: user.value?.displayName ?? '', locale: otherLocale.value.code } })
  await refreshSession()
  menuOpen.value = false
}
async function logout() {
  await $fetch('/api/v1/auth/logout', { method: 'POST' })
  await clear()
  await navigateTo('/login')
}
const railItem = 'grid size-11 place-items-center rounded-[10px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary'
</script>

<template>
  <div class="flex h-dvh">
    <nav
      :aria-label="t('nav.main')"
      class="flex w-16 shrink-0 flex-col items-center gap-1.5 border-e border-default bg-muted py-3.5"
    >
      <NuxtLink
        to="/"
        :aria-label="t('nav.home')"
        class="mb-2.5 grid size-11 place-items-center"
      >
        <svg
          width="26"
          height="26"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          class="text-primary"
          aria-hidden="true"
        ><circle
          cx="12"
          cy="12"
          r="9"
        /><path d="M12 7v5l3 2" /></svg>
      </NuxtLink>
      <NuxtLink
        v-for="r in rail"
        :key="r.to"
        :to="r.to"
        :aria-label="r.label"
        :title="r.label"
        :aria-current="current === r ? 'page' : undefined"
        :class="[railItem, current === r ? 'bg-sky-900 text-primary' : 'text-muted hover:bg-elevated hover:text-highlighted']"
      >
        <UIcon
          :name="r.icon"
          class="size-5"
        />
      </NuxtLink>

      <UPopover
        v-model:open="menuOpen"
        :content="{ side: 'right', align: 'end', sideOffset: 8 }"
        class="mt-auto"
      >
        <button
          type="button"
          :aria-label="t('nav.accountMenu')"
          class="grid size-10 place-items-center rounded-full border border-[#26394D] bg-[#1C2A3A] text-xs font-semibold text-primary outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {{ initials }}
        </button>
        <template #content>
          <div class="flex min-w-62 flex-col gap-0.5 p-2">
            <div class="mb-1 border-b border-default px-2.5 pt-2 pb-2.5">
              <p class="font-semibold text-highlighted">
                {{ user?.displayName || user?.username }}
              </p>
              <p class="text-xs text-muted">
                <span class="font-mono">{{ user?.username }}</span> · {{ user?.role ? roleLabel(t, user.role) : '' }}
              </p>
            </div>
            <button
              v-if="otherLocale"
              type="button"
              class="h-10 rounded-lg px-2.5 text-left hover:bg-elevated"
              @click="switchLanguage"
            >
              {{ t('nav.language', { lang: locales.find(l => l.code === locale)?.name ?? locale }) }}
            </button>
            <NuxtLink
              to="/account"
              class="flex h-10 items-center rounded-lg px-2.5 hover:bg-elevated"
              @click="menuOpen = false"
            >
              {{ t('nav.accountSettings') }}
            </NuxtLink>
            <button
              type="button"
              class="h-10 rounded-lg px-2.5 text-left text-error hover:bg-elevated"
              @click="logout"
            >
              {{ t('nav.signOut') }}
            </button>
          </div>
        </template>
      </UPopover>
    </nav>

    <div class="flex min-w-0 flex-1 flex-col">
      <header class="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-2.5 border-b border-default bg-[#0D1117] px-4 py-3 sm:px-7">
        <nav
          aria-label="Breadcrumb"
          class="flex min-w-0 items-center gap-1.5 text-[13px] text-muted"
        >
          <template
            v-for="(c, i) in crumbs"
            :key="i"
          >
            <span
              v-if="i"
              aria-hidden="true"
            >/</span>
            <NuxtLink
              v-if="c.to && i < crumbs.length - 1"
              :to="c.to"
              class="hover:text-highlighted"
              :class="c.mono && 'font-mono'"
            >{{ c.label }}</NuxtLink>
            <span
              v-else
              class="truncate"
              :class="[c.mono && 'font-mono', i === crumbs.length - 1 && i > 0 && 'text-highlighted']"
            >{{ c.label }}</span>
          </template>
        </nav>
        <div
          v-if="can('stack:read')"
          class="ms-auto flex items-center gap-1.5"
        >
          <NuxtLink
            to="/stacks?filter=attention"
            class="flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs"
            :class="counts.caution ? 'border-[#5C4716] bg-[#2A2110] text-warning' : 'border-default text-muted'"
          >
            <span class="size-1.5 rounded-full bg-current" />{{ t('nav.caution', { n: counts.caution }) }}
          </NuxtLink>
          <NuxtLink
            to="/stacks?filter=attention"
            class="flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs"
            :class="counts.fault ? 'border-[#5A2522] bg-[#2A1514] text-error' : 'border-default text-muted'"
          >
            <span class="size-1.5 rounded-full bg-current" />{{ t('nav.faults', { n: counts.fault }) }}
          </NuxtLink>
        </div>
      </header>

      <UDashboardGroup class="relative inset-auto min-h-0 flex-1">
        <slot />
      </UDashboardGroup>
    </div>
  </div>
</template>
