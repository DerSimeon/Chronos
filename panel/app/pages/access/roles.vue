<script setup lang="ts">
/** Read-only matrix of what each role may do (roles are defined in code, shared/utils/scopes.ts). */
const { t } = useI18n()
const groups = computed(() => {
  const by = new Map<string, Scope[]>()
  for (const s of SCOPES) by.set(s.split(':')[0]!, [...(by.get(s.split(':')[0]!) ?? []), s])
  return [...by.entries()]
})
</script>

<template>
  <UDashboardPanel id="roles">
    <template #header>
      <UDashboardNavbar :title="t('nav.access')" />
    </template>
    <template #body>
      <AccessTabs />
      <p class="max-w-3xl text-[13px] text-muted">
        {{ t('roles.intro') }}
      </p>
      <div class="overflow-x-auto rounded-[10px] border border-default">
        <table class="w-full min-w-[520px] border-separate border-spacing-0 text-[13px]">
          <thead>
            <tr>
              <th class="border-b border-default px-3.5 py-2.5 text-left text-xs font-medium text-muted">
                {{ t('roles.permission') }}
              </th>
              <th
                v-for="r in ROLES"
                :key="r"
                class="w-28 border-b border-default px-3.5 py-2.5 text-center text-xs font-medium text-muted"
              >
                {{ t(`role.${r}`) }}
              </th>
            </tr>
          </thead>
          <tbody>
            <template
              v-for="[group, scopes] in groups"
              :key="group"
            >
              <tr>
                <td
                  :colspan="ROLES.length + 1"
                  class="label-caps border-b border-muted bg-muted px-3.5 py-1.5 text-dimmed"
                >
                  {{ group }}
                </td>
              </tr>
              <tr
                v-for="s in scopes"
                :key="s"
              >
                <td class="border-b border-muted px-3.5 py-2 font-mono text-toned">
                  {{ s }}
                </td>
                <td
                  v-for="r in ROLES"
                  :key="r"
                  class="border-b border-muted px-3.5 py-2 text-center"
                >
                  <UIcon
                    v-if="ROLE_SCOPES[r].includes(s)"
                    name="i-lucide-check"
                    class="size-4 text-success"
                    :aria-label="t('roles.granted')"
                  />
                  <span
                    v-else
                    class="text-dimmed"
                    :aria-label="t('roles.denied')"
                  >—</span>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </template>
  </UDashboardPanel>
</template>
