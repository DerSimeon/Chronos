<script setup lang="ts">
/**
 * Boot sequence in the Flight Deck style: lamp test, then real system checks, then the greeting.
 * Rendered by the server too, so it covers the page until Vue has hydrated. Any key or click skips it.
 */
const emit = defineEmits<{ done: [] }>()
const { t } = useI18n()
const { user } = useUserSession()
// No language yet = the welcome step is still ahead: first sign-in.
const firstTime = computed(() => !user.value?.locale)
const name = computed(() => user.value?.displayName || user.value?.username || '')

type State = 'wait' | 'ok' | 'caution' | 'off'
interface Check { label: string, value: string, state: State }
const LAMPS = 8
const lit = ref(0)
const step = ref(0)
const leaving = ref(false)
const checks = ref<Check[]>([])
const progress = computed(() => Math.min(1, (lit.value / LAMPS + step.value) / (checks.value.length + 2)))

const clock = () => new Date().toLocaleTimeString('sv-SE', { timeZone: tryUseNuxtApp()?.$displayTz as string | undefined })

async function loadChecks() {
  const tz = (tryUseNuxtApp()?.$displayTz as string | undefined) ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  checks.value = [
    { label: 'NODE', value: '…', state: 'wait' },
    { label: 'STACKS', value: '…', state: 'wait' },
    { label: 'CLOCK', value: `${clock()} ${tz}`, state: 'ok' }
  ]
  const [ping, stacks, status] = await Promise.all([
    $fetch<{ ok: boolean, version?: string }>('/api/v1/node/ping').catch(() => null),
    $fetch<Stack[]>('/api/v1/stacks').catch(() => null),
    $fetch<Record<string, Container[]>>('/api/v1/status').catch(() => null)
  ])
  checks.value[0] = ping
    ? { label: 'NODE', value: ping.ok ? `local · docker ${ping.version}` : t('overview.unreachable'), state: ping.ok ? 'ok' : 'caution' }
    : { label: 'NODE', value: '—', state: 'off' }
  if (stacks && status) {
    const lamps = stacks.map(s => stackLamp(status[s.id] ?? []))
    const up = lamps.filter(l => l === 'ok').length
    const warn = lamps.filter(l => l === 'caution' || l === 'fault').length
    checks.value[1] = { label: 'STACKS', value: t('boot.stacks', { up, total: stacks.length }), state: warn ? 'caution' : stacks.length ? 'ok' : 'off' }
  } else {
    checks.value[1] = { label: 'STACKS', value: '—', state: 'off' }
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
let skipped = false
function finish() {
  if (leaving.value) return
  leaving.value = true
  setTimeout(() => emit('done'), 350)
}
function skip() {
  skipped = true
  finish()
}

onMounted(async () => {
  window.addEventListener('keydown', skip, { once: true })
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const data = loadChecks()
  if (reduced) {
    lit.value = LAMPS
    await data
    step.value = checks.value.length + 1
    await sleep(700)
    return finish()
  }
  // Lamp test: every lamp on, one after another.
  for (let i = 1; i <= LAMPS && !skipped; i++) {
    lit.value = i
    await sleep(55)
  }
  await sleep(120)
  // Checks: one line at a time; the data request has had the lamp test's time to answer (max 2.5 s).
  await Promise.race([data, sleep(2500)])
  for (let i = 1; i <= checks.value.length && !skipped; i++) {
    step.value = i
    await sleep(170)
  }
  step.value = checks.value.length + 1
  await sleep(900)
  finish()
})
onBeforeUnmount(() => window.removeEventListener('keydown', skip))

const stateText: Record<State, string> = { wait: '···', ok: 'OK', caution: 'CHECK', off: '—' }
const stateClass: Record<State, string> = { wait: 'text-dimmed', ok: 'text-success', caution: 'text-warning', off: 'text-dimmed' }
</script>

<template>
  <div
    data-boot
    class="boot fixed inset-0 z-[200] grid place-items-center bg-default p-6 transition-opacity duration-300"
    :class="leaving && 'pointer-events-none opacity-0'"
    role="status"
    :aria-label="t('boot.label')"
    @click="skip"
  >
    <div class="w-full max-w-md font-mono">
      <div class="flex items-center gap-2 border-b border-default pb-3">
        <span class="boot-mark size-2 bg-primary" />
        <span class="font-condensed text-lg font-semibold tracking-[0.3em] text-highlighted">CHRONOS</span>
        <span class="ms-auto label-caps text-dimmed">{{ t('boot.systemCheck') }}</span>
      </div>

      <div class="flex items-center gap-3 py-4">
        <div class="flex gap-1.5">
          <span
            v-for="i in LAMPS"
            :key="i"
            class="size-2 rounded-full transition-colors duration-150"
            :class="i <= lit ? (i === LAMPS ? 'bg-primary' : 'bg-success') : 'bg-accented'"
          />
        </div>
        <span
          class="label-caps transition-opacity duration-200"
          :class="lit === LAMPS ? 'text-success opacity-100' : 'opacity-0'"
        >{{ t('boot.lampTest') }}</span>
      </div>

      <ul class="space-y-1 text-xs">
        <li
          v-for="(c, i) in checks"
          :key="c.label"
          class="flex gap-3 transition-all duration-200"
          :class="step > i ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0'"
        >
          <span class="w-14 text-dimmed">{{ c.label }}</span>
          <span class="min-w-0 flex-1 truncate text-highlighted">{{ c.value }}</span>
          <span :class="stateClass[c.state]">{{ stateText[c.state] }}</span>
        </li>
      </ul>

      <div class="mt-4 flex gap-px">
        <span
          v-for="i in 24"
          :key="i"
          class="h-1 flex-1 transition-colors duration-150"
          :class="i / 24 <= progress ? 'bg-primary' : 'bg-accented'"
        />
      </div>

      <div
        class="mt-6 h-16 transition-all duration-500"
        :class="step > checks.length && checks.length ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'"
      >
        <p class="label-caps text-dimmed">
          {{ t(firstTime ? 'boot.welcome' : 'boot.welcomeBack') }}
        </p>
        <p class="mt-1 truncate font-sans text-3xl font-semibold tracking-tight text-highlighted">
          {{ name }}<span class="text-primary">.</span>
        </p>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* If the app never hydrates (script blocked, crash), the overlay must not trap the page. */
.boot {
  animation: boot-failsafe 0s linear 8s forwards;
}
@keyframes boot-failsafe {
  to {
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
  }
}
.boot-mark {
  animation: boot-mark 1.2s ease-in-out infinite;
}
@keyframes boot-mark {
  50% {
    opacity: 0.35;
  }
}
@media (prefers-reduced-motion: reduce) {
  .boot-mark {
    animation: none;
  }
}
</style>
