<script setup lang="ts">
/** Schedules of one stack: list with run-now / enable / edit / delete, and a create/edit modal with a next-runs preview. */
const props = defineProps<{ stackId: string, services: string[], primaryService: string | null }>()
const emit = defineEmits<{ ran: [run: JobRun] }>()

interface Schedule {
  id: string
  name: string
  cron: string
  tz: string
  action: 'restart' | 'command' | 'redeploy'
  params: { service?: string, command?: string }
  enabled: boolean
  lastRunAt: string | null
  nextRunAt: string | null
}

const toast = useToast()
const { can } = useScopes()
const base = `/api/v1/stacks/${props.stackId}/schedules`
const { data: schedules, refresh } = await useFetch<Schedule[]>(base, { default: () => [] })

const ACTIONS = [
  { label: 'Console command', value: 'command' },
  { label: 'Restart', value: 'restart' },
  { label: 'Redeploy (pull + recreate)', value: 'redeploy' }
]
const PRESETS = [
  { label: 'Every minute', cron: '* * * * *' },
  { label: 'Hourly', cron: '0 * * * *' },
  { label: 'Daily 04:00', cron: '0 4 * * *' },
  { label: 'Mondays 05:00', cron: '0 5 * * 1' }
]
// Reka's select can't hold an empty string; this stands for "no service param".
const DEFAULT = '_default'
const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone

const open = ref(false)
const editing = ref<string | null>(null)
const blank = () => ({ name: '', cron: '0 4 * * *', tz: localTz, action: 'command' as Schedule['action'], service: DEFAULT, command: '', enabled: true })
const form = reactive(blank())
const saving = ref(false)

function openCreate() {
  editing.value = null
  Object.assign(form, blank())
  open.value = true
}
function openEdit(s: Schedule) {
  editing.value = s.id
  Object.assign(form, { name: s.name, cron: s.cron, tz: s.tz, action: s.action, service: s.params.service ?? DEFAULT, command: s.params.command ?? '', enabled: s.enabled })
  open.value = true
}

const cronError = computed(() => cronProblem(form.cron, form.tz))
const preview = computed(() => nextRuns(form.cron, form.tz, 5))
const serviceItems = computed(() => [{ label: props.primaryService ? `Default (${props.primaryService})` : 'All services', value: DEFAULT }, ...props.services.map(s => ({ label: s, value: s }))])

async function save() {
  saving.value = true
  const body = {
    name: form.name, cron: form.cron, tz: form.tz, action: form.action, enabled: form.enabled,
    params: { ...(form.service !== DEFAULT ? { service: form.service } : {}), ...(form.action === 'command' ? { command: form.command } : {}) }
  }
  try {
    await $fetch(editing.value ? `${base}/${editing.value}` : base, { method: editing.value ? 'PATCH' : 'POST', body })
    open.value = false
    await refresh()
  } catch (e) {
    toast.add({ title: 'Could not save schedule', description: errorMessage(e), color: 'error' })
  } finally {
    saving.value = false
  }
}

async function setEnabled(s: Schedule, enabled: boolean) {
  try {
    await $fetch(`${base}/${s.id}`, { method: 'PATCH', body: { enabled } })
    await refresh()
  } catch (e) {
    toast.add({ title: 'Update failed', description: errorMessage(e), color: 'error' })
  }
}
async function runNow(s: Schedule) {
  try {
    emit('ran', await $fetch<JobRun>(`${base}/${s.id}/run`, { method: 'POST' }))
    await refresh()
  } catch (e) {
    toast.add({ title: `${s.name} did not start`, description: errorMessage(e), color: 'error' })
  }
}
const deleting = ref<Schedule | null>(null)
async function remove() {
  const s = deleting.value!
  try {
    await $fetch(`${base}/${s.id}`, { method: 'DELETE' })
    deleting.value = null
    await refresh()
  } catch (e) {
    toast.add({ title: 'Delete failed', description: errorMessage(e), color: 'error' })
  }
}

function describe(s: Schedule) {
  if (s.action === 'command') return `${s.params.service ?? props.primaryService ?? '?'} > ${s.params.command}`
  if (s.action === 'restart') return `restart ${s.params.service ?? 'all'}`
  return 'pull + up --force-recreate'
}
const menu = (s: Schedule) => [[
  { label: 'Edit', icon: 'i-lucide-pencil', onSelect: () => openEdit(s) },
  { label: s.enabled ? 'Disable' : 'Enable', icon: s.enabled ? 'i-lucide-pause' : 'i-lucide-play', onSelect: () => setEnabled(s, !s.enabled) }
], [{ label: 'Delete…', icon: 'i-lucide-trash-2', onSelect: () => (deleting.value = s) }]]
</script>

<template>
  <div class="space-y-2 pt-2">
    <div
      v-if="!schedules.length"
      class="rounded-sm border border-dashed border-default p-6 text-center"
    >
      <p class="label-caps text-dimmed">
        No schedules
      </p>
      <p class="mt-1 text-sm text-muted">
        Restart nightly, announce a reboot in the console, or redeploy on a timer.
      </p>
      <UButton
        v-if="can('schedule:write')"
        label="New schedule"
        icon="i-lucide-plus"
        size="sm"
        class="mt-3"
        @click="openCreate"
      />
    </div>

    <div
      v-if="schedules.length && can('schedule:write')"
      class="flex justify-end"
    >
      <UButton
        label="New schedule"
        icon="i-lucide-plus"
        size="xs"
        color="neutral"
        variant="outline"
        @click="openCreate"
      />
    </div>
    <ul
      v-if="schedules.length"
      class="divide-y divide-default rounded-sm border border-default"
    >
      <li
        v-for="s in schedules"
        :key="s.id"
        class="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2"
        :class="!s.enabled && 'opacity-60'"
      >
        <span
          class="size-2 shrink-0 rounded-full"
          :class="lampTone[s.enabled ? 'ok' : 'off'].lamp"
          :title="s.enabled ? 'Enabled' : 'Disabled'"
        />
        <div class="min-w-0 flex-1 basis-48">
          <p class="truncate font-mono text-sm text-highlighted">
            {{ s.name }}
          </p>
          <p class="truncate font-mono text-xs text-muted">
            {{ describe(s) }}
          </p>
        </div>
        <div class="basis-36 font-mono text-xs">
          <p class="text-highlighted">
            {{ s.cron }}
          </p>
          <p class="text-dimmed">
            {{ s.tz }}
          </p>
        </div>
        <div class="basis-40 font-mono text-xs">
          <p :title="formatDate(s.nextRunAt)">
            <span class="label-caps me-1.5 text-dimmed">NEXT</span>
            <span :class="s.enabled ? 'text-highlighted' : 'text-dimmed'">{{ s.enabled ? timeAgo(s.nextRunAt) : 'off' }}</span>
          </p>
          <p :title="formatDate(s.lastRunAt)">
            <span class="label-caps me-1.5 text-dimmed">LAST</span>
            <span class="text-muted">{{ timeAgo(s.lastRunAt) }}</span>
          </p>
        </div>
        <div class="ms-auto flex items-center gap-1">
          <UButton
            v-if="can('schedule:run')"
            label="Run now"
            color="neutral"
            variant="outline"
            size="xs"
            @click="runNow(s)"
          />
          <UDropdownMenu
            v-if="can('schedule:write')"
            :items="menu(s)"
          >
            <UButton
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              size="xs"
              :aria-label="`More for ${s.name}`"
            />
          </UDropdownMenu>
        </div>
      </li>
    </ul>

    <UModal
      v-model:open="open"
      :title="editing ? 'Edit schedule' : 'New schedule'"
    >
      <template #body>
        <form
          id="schedule-form"
          class="space-y-4"
          @submit.prevent="save"
        >
          <UFormField
            label="Name"
            required
          >
            <UInput
              v-model="form.name"
              placeholder="nightly-restart"
              class="w-full"
              :ui="{ base: 'font-mono' }"
            />
          </UFormField>
          <UFormField
            label="Action"
            required
          >
            <USelect
              v-model="form.action"
              :items="ACTIONS"
              class="w-full"
            />
          </UFormField>
          <UFormField
            v-if="form.action !== 'redeploy'"
            label="Service"
          >
            <USelect
              v-model="form.service"
              :items="serviceItems"
              class="w-full"
            />
          </UFormField>
          <UFormField
            v-if="form.action === 'command'"
            label="Command"
            required
            help="One line, typed into the server console."
          >
            <UInput
              v-model="form.command"
              placeholder="say Restart in 5 minutes"
              class="w-full"
              :ui="{ base: 'font-mono' }"
            />
          </UFormField>
          <div class="grid gap-4 sm:grid-cols-[1fr_12rem]">
            <UFormField
              label="Cron"
              required
              :error="cronError ?? undefined"
              help="minute hour day month weekday"
            >
              <UInput
                v-model="form.cron"
                class="w-full"
                :ui="{ base: 'font-mono' }"
              />
            </UFormField>
            <UFormField
              label="Timezone"
              required
            >
              <UInput
                v-model="form.tz"
                class="w-full"
                :ui="{ base: 'font-mono' }"
              />
            </UFormField>
          </div>
          <div class="flex flex-wrap gap-1">
            <UButton
              v-for="p in PRESETS"
              :key="p.cron"
              :label="p.label"
              color="neutral"
              :variant="form.cron === p.cron ? 'subtle' : 'ghost'"
              size="xs"
              @click="form.cron = p.cron"
            />
          </div>
          <div
            v-if="preview.length"
            class="rounded-sm border border-default bg-muted px-3 py-2"
          >
            <p class="label-caps text-dimmed">
              Next runs (your time)
            </p>
            <ol class="mt-1 space-y-0.5 font-mono text-xs text-highlighted">
              <li
                v-for="d in preview"
                :key="d.toISOString()"
              >
                {{ formatDate(d) }}
              </li>
            </ol>
          </div>
          <UCheckbox
            v-model="form.enabled"
            label="Enabled"
          />
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            label="Cancel"
            color="neutral"
            variant="ghost"
            @click="open = false"
          />
          <UButton
            type="submit"
            form="schedule-form"
            :label="editing ? 'Save' : 'Create'"
            :loading="saving"
            :disabled="!form.name || !!cronError || (form.action === 'command' && !form.command)"
          />
        </div>
      </template>
    </UModal>

    <UModal
      :open="!!deleting"
      :title="`Delete ${deleting?.name}?`"
      description="Its past runs stay in the history."
      @update:open="(v) => { if (!v) deleting = null }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            label="Cancel"
            color="neutral"
            variant="ghost"
            @click="deleting = null"
          />
          <UButton
            label="Delete"
            color="error"
            @click="remove"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
