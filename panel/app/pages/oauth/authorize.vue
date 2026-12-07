<script setup lang="ts">
/** An MCP client asks to act as the signed-in user: pick permissions, stacks and lifetime, then allow or deny. */
definePageMeta({ layout: false })

interface Info { client: { name: string, host: string, site: string | null }, grantable: string[], elevated: string[], requested: string[], restrictedTo: string[], days: number[] }
const route = useRoute()
const { t } = useI18n()
const { user } = useUserSession()
const request = Object.fromEntries(Object.entries(route.query).map(([k, v]) => [k, String(Array.isArray(v) ? v[0] : v ?? '')]))
const { data: info, error: loadError } = await useFetch<Info>('/api/v1/oauth/authorize', { query: request })
const { data: stacks } = await useFetch<{ id: string, name: string }[]>('/api/v1/stacks', { default: () => [] })
const stackItems = computed(() => stacks.value.map(s => ({ label: s.name, value: s.id })))

/** `stack:deploy` -> row `stack`, box `deploy`: one compact row per area instead of one line per scope. */
function rows(scopes: string[]) {
  const m = new Map<string, string[]>()
  for (const s of scopes) {
    const i = s.indexOf(':')
    m.set(s.slice(0, i), [...(m.get(s.slice(0, i)) ?? []), s])
  }
  return [...m].map(([area, list]) => ({ area, list }))
}
const normal = computed(() => rows((info.value?.grantable ?? []).filter(s => !info.value?.elevated.includes(s))))
const elevated = computed(() => rows(info.value?.elevated ?? []))

const form = reactive({ scopes: [...(info.value?.requested ?? [])], resourceIds: [] as string[], days: 30 })
const picked = computed(() => form.scopes.filter(s => info.value?.elevated.includes(s)))
const confirming = ref(false)
watch(picked, () => (confirming.value = false))
const toggle = (s: string, on: boolean) => (form.scopes = on ? withReadScopes([...form.scopes, s], x => !!info.value?.grantable.includes(x)) : form.scopes.filter(x => x !== s))
const error = ref('')
const busy = ref(false)
async function decide(approve: boolean) {
  // Admin-level picks take a second, explicit click (the server refuses them without confirmElevated).
  if (approve && picked.value.length && !confirming.value) return (confirming.value = true)
  error.value = ''
  busy.value = true
  try {
    const r = await $fetch<{ redirect: string }>('/api/v1/oauth/authorize', { method: 'POST', body: { request, approve, ...form, confirmElevated: confirming.value } })
    await navigateTo(r.redirect, { external: true })
  } catch (e) {
    error.value = errorMessage(e)
    busy.value = false
  }
}
</script>

<template>
  <main class="grid min-h-dvh place-items-center p-4">
    <div class="w-full max-w-lg rounded-sm border border-default bg-muted">
      <div class="flex items-center gap-2 border-b border-default px-4 py-2.5">
        <span class="size-1.5 bg-primary" />
        <span class="font-condensed text-[15px] font-semibold tracking-[0.18em] text-highlighted">CHRONOS</span>
        <span class="ms-auto label-caps text-dimmed">{{ t('oauth.title') }}</span>
      </div>

      <div
        v-if="loadError || !info"
        role="alert"
        class="px-4 py-4 text-sm text-error"
      >
        {{ t('oauth.invalid') }} {{ loadError?.statusMessage ?? '' }}
      </div>

      <div
        v-else
        class="space-y-3 px-4 py-3 text-sm"
      >
        <p class="text-toned">
          <i18n-t
            keypath="oauth.asks"
            scope="global"
          >
            <template #client>
              <span class="font-semibold text-highlighted">{{ info.client.name }}</span>
            </template>
            <template #user>
              <span class="font-mono text-highlighted">{{ user?.username }}</span>
            </template>
          </i18n-t>
          <span
            v-if="info.client.site"
            class="block text-xs text-muted"
          >{{ t('oauth.site') }} <span class="font-mono">{{ info.client.site }}</span></span>
          <span class="block text-xs text-muted">{{ t('oauth.redirect') }} <span class="font-mono">{{ info.client.host }}</span></span>
        </p>

        <fieldset>
          <legend class="mb-1 text-xs font-medium text-muted">
            {{ t('oauth.scopes') }}
          </legend>
          <div
            v-for="r in normal"
            :key="r.area"
            class="grid grid-cols-[4.5rem_1fr] items-baseline py-0.5"
          >
            <span class="font-mono text-xs text-dimmed">{{ r.area }}</span>
            <div class="flex flex-wrap gap-x-3 gap-y-0.5">
              <UCheckbox
                v-for="s in r.list"
                :key="s"
                size="sm"
                :model-value="form.scopes.includes(s)"
                :disabled="readScopeLocked(form.scopes, s)"
                :label="s.slice(r.area.length + 1)"
                :aria-label="s"
                :ui="{ label: 'font-mono text-xs' }"
                @update:model-value="(v) => toggle(s, v === true)"
              />
            </div>
          </div>
        </fieldset>

        <fieldset
          v-if="elevated.length"
          class="rounded-sm border border-warning/40 px-2.5 py-1.5"
        >
          <legend class="px-1 text-xs font-medium text-warning">
            {{ t('oauth.elevated') }}
          </legend>
          <div
            v-for="r in elevated"
            :key="r.area"
            class="grid grid-cols-[4rem_1fr] items-baseline py-0.5"
          >
            <span class="font-mono text-xs text-dimmed">{{ r.area }}</span>
            <div class="flex flex-wrap gap-x-3 gap-y-0.5">
              <UCheckbox
                v-for="s in r.list"
                :key="s"
                size="sm"
                color="warning"
                :model-value="form.scopes.includes(s)"
                :disabled="readScopeLocked(form.scopes, s)"
                :label="s.slice(r.area.length + 1)"
                :aria-label="s"
                :ui="{ label: 'font-mono text-xs' }"
                @update:model-value="(v) => toggle(s, v === true)"
              />
            </div>
          </div>
          <p class="pt-0.5 text-xs text-dimmed">
            {{ t('oauth.elevatedHelp') }}
          </p>
        </fieldset>

        <div class="grid grid-cols-[1fr_8rem] gap-3">
          <UFormField
            :label="t('users.stacks')"
            :help="info.restrictedTo.length ? t('oauth.stacksRequired') : t('oauth.stacksHelp')"
          >
            <USelectMenu
              v-model="form.resourceIds"
              :items="stackItems"
              value-key="value"
              multiple
              :placeholder="t('users.allStacks')"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('oauth.days')">
            <USelect
              v-model="form.days"
              :items="info.days"
              class="w-full font-mono"
            />
          </UFormField>
        </div>

        <p
          v-if="confirming"
          role="alert"
          class="rounded-sm border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning"
        >
          {{ t('oauth.elevatedWarn', { list: picked.join(', ') }) }}
        </p>

        <div class="flex gap-2">
          <UButton
            :label="t('oauth.deny')"
            color="neutral"
            variant="outline"
            class="flex-1 justify-center"
            :disabled="busy"
            @click="decide(false)"
          />
          <UButton
            :label="confirming ? t('oauth.confirmElevated') : t('oauth.allow')"
            :color="confirming ? 'warning' : 'primary'"
            class="flex-1 justify-center"
            :loading="busy"
            :disabled="!form.scopes.length"
            @click="decide(true)"
          />
        </div>
      </div>

      <div
        v-if="error"
        role="alert"
        class="flex items-start gap-2 border-t border-error bg-error/12 px-4 py-2 text-sm text-error"
      >
        <span class="mt-1.5 size-1.5 shrink-0 rounded-full bg-error" />{{ error }}
      </div>
    </div>
  </main>
</template>
