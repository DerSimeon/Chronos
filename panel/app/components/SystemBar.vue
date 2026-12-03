<script setup lang="ts">
/**
 * Master caution bar across every page: node and Docker state, how many stacks are up, and
 * caution/fault annunciators that light when any stack is off-nominal. Click-through to the stacks list.
 */
const { can } = useScopes()
const { t } = useI18n()
const { counts } = useFleet()
const { data: ping, refresh } = useFetch<{ ok: boolean, version?: string, error?: string }>('/api/v1/node/ping', { key: 'node-ping', immediate: can('node:read') })

const now = ref<Date | null>(null)
onMounted(() => {
  now.value = new Date()
  const tick = setInterval(() => (now.value = new Date()), 1000)
  const poll = setInterval(() => can('node:read') && refresh(), 30_000)
  onBeforeUnmount(() => {
    clearInterval(tick)
    clearInterval(poll)
  })
})
const clock = computed(() => now.value?.toTimeString().slice(0, 8) ?? '--:--:--')
const dockerLamp = computed<Lamp>(() => (!ping.value ? 'off' : ping.value.ok ? 'ok' : 'fault'))
</script>

<template>
  <header class="flex h-8 shrink-0 items-stretch overflow-hidden whitespace-nowrap border-b border-default bg-muted text-xs">
    <NuxtLink
      to="/"
      class="flex items-center gap-2 border-e border-default px-3 font-condensed text-[13px] font-semibold tracking-[0.18em] text-highlighted"
    >
      <span class="size-1.5 bg-primary" />CHRONOS
    </NuxtLink>

    <div
      class="flex items-center gap-2 border-e border-default px-3"
      :title="ping?.ok ? `Docker ${ping.version}` : ping?.error"
    >
      <span
        class="size-1.5 rounded-full"
        :class="lampTone[dockerLamp].lamp"
      />
      <span class="hidden label-caps text-muted sm:inline">{{ t('bar.node') }}</span>
      <span class="hidden font-mono text-muted sm:inline">{{ ping?.ok ? `docker ${ping.version}` : ping ? t('bar.dockerDown') : '' }}</span>
    </div>

    <NuxtLink
      v-if="can('stack:read')"
      to="/stacks"
      class="flex items-center gap-2 border-e border-default px-3 hover:bg-elevated"
    >
      <span class="label-caps text-muted">{{ t('bar.stacks') }}</span>
      <span class="font-mono text-highlighted">{{ counts.up }}/{{ counts.total }}</span>
      <span class="hidden label-caps text-muted sm:inline">{{ t('bar.up') }}</span>
    </NuxtLink>

    <NuxtLink
      v-if="counts.caution"
      to="/stacks"
      class="flex items-center gap-2 border-e border-default bg-warning px-3 text-inverted"
    >
      <span class="label-caps">{{ t('lamp.caution') }}</span><span class="font-mono font-semibold">{{ counts.caution }}</span>
    </NuxtLink>
    <NuxtLink
      v-if="counts.fault"
      to="/stacks"
      class="flex items-center gap-2 border-e border-default bg-error px-3 text-inverted"
    >
      <span class="label-caps">{{ t('lamp.fault') }}</span><span class="font-mono font-semibold">{{ counts.fault }}</span>
    </NuxtLink>

    <div class="ms-auto hidden items-center border-s border-default px-3 font-mono text-muted tabular-nums sm:flex">
      {{ clock }}
    </div>
  </header>
</template>
