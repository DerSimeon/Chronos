<script setup lang="ts">
const { t } = useI18n()
const { can } = useScopes()
const toast = useToast()

const { data, refresh } = await useFetch<Network[]>('/api/v1/networks', { key: 'networks', default: () => [] })
const newName = ref('')
const busy = ref(false)
const confirming = ref<string | null>(null)

async function run(fn: () => Promise<unknown>) {
  busy.value = true
  try {
    await fn()
    await refresh()
    return true
  } catch (e) {
    toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
    return false
  } finally {
    busy.value = false
  }
}

async function create() {
  const name = newName.value.trim()
  if (name && await run(() => $fetch('/api/v1/networks', { method: 'POST', body: { name } }))) newName.value = ''
}
async function remove(name: string) {
  confirming.value = null
  await run(() => $fetch(`/api/v1/networks/${name}`, { method: 'DELETE' }))
}
</script>

<template>
  <UDashboardPanel id="networks">
    <template #header>
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-6 sm:px-7">
        <h1 class="text-[22px] font-semibold text-highlighted">
          {{ t('networks.title') }}
        </h1>
        <span class="text-[13px] text-muted">{{ t('networks.subtitle') }}</span>
      </div>
    </template>

    <template #body>
      <div class="flex max-w-4xl flex-col gap-4">
        <div
          v-if="can('network:write')"
          class="card flex flex-wrap items-end gap-2 p-4"
        >
          <UFormField
            :label="t('networks.name')"
            :hint="t('networks.nameHint')"
            class="min-w-64 flex-1"
          >
            <UInput
              v-model="newName"
              placeholder="haven"
              class="w-full font-mono"
              @keydown.enter="create"
            />
          </UFormField>
          <UButton
            :label="t('networks.create')"
            :loading="busy"
            :disabled="!newName.trim()"
            @click="create"
          />
        </div>

        <p
          v-if="!data.length"
          class="text-muted"
        >
          {{ t('networks.empty') }}
        </p>
        <DeckPanel
          v-for="n in data"
          :key="n.name"
          :title="n.name"
        >
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <span class="font-mono text-muted">{{ n.dockerName }}</span>
            <span class="text-muted">{{ t('networks.created', { when: timeAgo(n.createdAt) }) }}</span>
            <div
              v-if="can('network:write')"
              class="ms-auto flex gap-2"
            >
              <template v-if="confirming === n.name">
                <UButton
                  :label="t('networks.confirmDelete')"
                  color="error"
                  size="xs"
                  :loading="busy"
                  @click="remove(n.name)"
                />
                <UButton
                  :label="t('common.cancel')"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  @click="confirming = null"
                />
              </template>
              <UButton
                v-else
                :label="t('networks.delete')"
                color="neutral"
                variant="outline"
                size="xs"
                :disabled="n.stacks.length > 0"
                :title="n.stacks.length ? t('networks.detachFirst') : undefined"
                @click="confirming = n.name"
              />
            </div>
          </div>
          <p class="label-caps mt-4 mb-2">
            {{ t('networks.members') }}
          </p>
          <p
            v-if="!n.stacks.length"
            class="text-sm text-muted"
          >
            {{ t('networks.noMembers') }}
          </p>
          <div
            v-for="s in n.stacks"
            :key="s.id"
            class="flex flex-wrap items-center gap-3 py-1 text-sm"
          >
            <ULink
              :to="`/stacks/${s.id}`"
              class="w-56 truncate text-highlighted hover:text-primary"
            >
              {{ s.name }}
            </ULink>
            <code class="font-mono text-muted">{{ s.slug }}</code>
          </div>
        </DeckPanel>
        <p class="text-xs text-muted">
          {{ t('networks.how') }}
        </p>
      </div>
    </template>
  </UDashboardPanel>
</template>
