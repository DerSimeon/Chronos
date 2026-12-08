<script setup lang="ts">
/**
 * Minecraft network: the Velocity proxy (plugins/velocity) reports every ~5 s; this page polls the last report.
 * Proxy card on the left, one line per backend (animated while the backend is up), click a backend for its players.
 */
interface McServer { name: string, address: string, online: boolean, players: string[] }
interface McView { online: number, servers: McServer[], at: string, stale: boolean }

const { t } = useI18n()
const { data, refresh, pending } = await useFetch<McView | null>('/api/v1/mc', { key: 'mc', default: () => null })

const REFRESH_S = 5
const left = ref(REFRESH_S)
async function refreshNow() {
  left.value = REFRESH_S
  await refresh()
}
onMounted(() => {
  const timer = setInterval(() => {
    if (--left.value <= 0) void refreshNow()
  }, 1000)
  onBeforeUnmount(() => clearInterval(timer))
})

const selected = ref<string | null>(null)
const detail = computed(() => data.value?.servers.find(s => s.name === selected.value) ?? null)
const toggle = (name: string) => (selected.value = selected.value === name ? null : name)

// Fixed card geometry, so the SVG lines need no DOM measuring: backend i is centred at i * (H + GAP) + H / 2.
const H = 64
const GAP = 12
const W = 96
const height = computed(() => Math.max(H, (data.value?.servers.length ?? 0) * (H + GAP) - GAP))
const path = (i: number) => {
  const y0 = height.value / 2
  const y = i * (H + GAP) + H / 2
  return `M0 ${y0} C ${W / 2} ${y0}, ${W / 2} ${y}, ${W} ${y}`
}
const up = (s: McServer) => s.online && !data.value?.stale
</script>

<template>
  <UDashboardPanel id="minecraft">
    <template #header>
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-6 sm:px-7">
        <h1 class="text-[22px] font-semibold text-highlighted">
          {{ t('mc.title') }}
        </h1>
        <span class="text-[13px] text-muted">{{ t('mc.subtitle') }}</span>
        <span class="ms-auto flex items-center gap-3 text-xs text-muted">
          <span class="font-mono">{{ t('mc.next', { s: left }) }}</span>
          <UButton
            :label="t('mc.refresh')"
            icon="i-lucide-refresh-cw"
            color="neutral"
            variant="outline"
            size="xs"
            :loading="pending"
            @click="refreshNow"
          />
        </span>
      </div>
    </template>

    <template #body>
      <div class="flex max-w-4xl flex-col gap-4">
        <div
          v-if="!data"
          class="card p-4 text-sm text-muted"
        >
          {{ t('mc.empty') }}
        </div>

        <template v-else>
          <p
            v-if="data.stale"
            class="text-sm text-warning"
          >
            {{ t('mc.stale', { when: timeAgo(data.at) }) }}
          </p>

          <div class="flex items-center">
            <div
              class="card flex w-52 shrink-0 flex-col gap-1 px-4 py-3.5"
              :class="data.stale ? lampTone.caution.tile : ''"
            >
              <span class="flex items-center gap-2">
                <span
                  class="size-2 rounded-full"
                  :class="lampTone[data.stale ? 'caution' : 'ok'].lamp"
                />
                <span class="font-medium text-highlighted">{{ t('mc.proxy') }}</span>
              </span>
              <span class="text-xs text-muted">{{ t('mc.players', { n: data.online }) }}</span>
              <span class="font-mono text-[22px] text-highlighted">{{ data.online }}</span>
            </div>

            <svg
              :width="W"
              :height="height"
              :viewBox="`0 0 ${W} ${height}`"
              class="hidden shrink-0 sm:block"
              aria-hidden="true"
            >
              <path
                v-for="(s, i) in data.servers"
                :key="s.name"
                :d="path(i)"
                fill="none"
                stroke-width="1.5"
                :class="up(s) ? 'mc-flow stroke-success' : 'stroke-(--ui-text-dimmed)'"
              />
            </svg>

            <div class="ms-3 flex min-w-0 flex-1 flex-col gap-3 sm:ms-0">
              <p
                v-if="!data.servers.length"
                class="text-sm text-muted"
              >
                {{ t('mc.noServers') }}
              </p>
              <button
                v-for="s in data.servers"
                :key="s.name"
                type="button"
                :aria-pressed="selected === s.name"
                :style="{ height: `${H}px` }"
                class="card flex items-center gap-3 px-4 text-left transition-colors hover:border-accented focus-visible:outline-2 focus-visible:outline-primary"
                :class="[selected === s.name ? 'ring-1 ring-primary' : '', up(s) ? '' : lampTone.off.tile]"
                @click="toggle(s.name)"
              >
                <span
                  class="size-2 shrink-0 rounded-full"
                  :class="lampTone[up(s) ? 'ok' : 'off'].lamp"
                />
                <span class="flex min-w-0 flex-col">
                  <span class="truncate font-mono font-medium text-highlighted">{{ s.name }}</span>
                  <span class="truncate font-mono text-xs text-muted">{{ s.address }}</span>
                </span>
                <span class="ms-auto text-right">
                  <span class="block font-mono text-lg text-highlighted">{{ s.players.length }}</span>
                  <span
                    class="block text-xs"
                    :class="lampText[up(s) ? 'ok' : 'off']"
                  >{{ s.online ? t('mc.up') : t('mc.down') }}</span>
                </span>
              </button>
            </div>
          </div>

          <DeckPanel
            v-if="detail"
            :title="detail.name"
          >
            <template #actions>
              <UButton
                icon="i-lucide-x"
                color="neutral"
                variant="ghost"
                size="xs"
                :aria-label="t('common.close')"
                @click="selected = null"
              />
            </template>
            <p
              v-if="!detail.players.length"
              class="text-sm text-muted"
            >
              {{ t('mc.noPlayers') }}
            </p>
            <ul
              v-else
              class="flex flex-wrap gap-2"
            >
              <li
                v-for="p in [...detail.players].sort((a, b) => a.localeCompare(b))"
                :key="p"
                class="rounded-md border border-default px-2 py-0.5 font-mono text-sm"
              >
                {{ p }}
              </li>
            </ul>
          </DeckPanel>
        </template>
      </div>
    </template>
  </UDashboardPanel>
</template>
