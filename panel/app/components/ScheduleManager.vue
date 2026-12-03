<script setup lang="ts">
/** Schedules of one stack: list with run-now / enable / edit / delete, and a create/edit modal with a next-runs preview. */
const props = defineProps<{ stackId: string, services: string[], primaryService: string | null }>()
const emit = defineEmits<{ ran: [run: JobRun] }>()

interface Schedule {
  id: string
  name: string
  cron: string
  tz: string
  action: 'restart' | 'command' | 'redeploy' | 'backup_files' | 'backup_pg'
  params: { service?: string, command?: string, retention?: { keepLast?: number, keepDays?: number }, offsite?: boolean }
  enabled: boolean
  lastRunAt: string | null
  nextRunAt: string | null
}

const toast = useToast()
const { t } = useI18n()
const { can } = useScopes()
const base = `/api/v1/stacks/${props.stackId}/schedules`
const { data: schedules, refresh } = await useFetch<Schedule[]>(base, { default: () => [] })

const ACTIONS = computed(() => [
  { label: t('sched.actionCommand'), value: 'command' },
  { label: t('sched.actionRestart'), value: 'restart' },
  { label: t('sched.actionRedeploy'), value: 'redeploy' },
  { label: t('sched.actionBackupFiles'), value: 'backup_files' },
  { label: t('sched.actionBackupPg'), value: 'backup_pg' }
])
const isBackup = computed(() => form.action.startsWith('backup_'))
const PRESETS = computed(() => [
  { label: t('sched.everyMinute'), cron: '* * * * *' },
  { label: t('sched.hourly'), cron: '0 * * * *' },
  { label: t('sched.daily'), cron: '0 4 * * *' },
  { label: t('sched.mondays'), cron: '0 5 * * 1' }
])
// Reka's select can't hold an empty string; this stands for "no service param".
const DEFAULT = '_default'
const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone

const open = ref(false)
const editing = ref<string | null>(null)
const blank = () => ({ name: '', cron: '0 4 * * *', tz: localTz, action: 'command' as Schedule['action'], service: DEFAULT, command: '', keepLast: 7 as number | undefined, offsite: false, enabled: true })
const form = reactive(blank())
const saving = ref(false)

function openCreate() {
  editing.value = null
  Object.assign(form, blank())
  open.value = true
}
function openEdit(s: Schedule) {
  editing.value = s.id
  Object.assign(form, { name: s.name, cron: s.cron, tz: s.tz, action: s.action, service: s.params.service ?? DEFAULT, command: s.params.command ?? '', keepLast: s.params.retention?.keepLast, offsite: !!s.params.offsite, enabled: s.enabled })
  open.value = true
}

const cronError = computed(() => cronProblem(form.cron, form.tz))
const preview = computed(() => nextRuns(form.cron, form.tz, 5))
const serviceItems = computed(() => [{ label: props.primaryService ? t('sched.defaultService', { service: props.primaryService }) : t('sched.allServices'), value: DEFAULT }, ...props.services.map(s => ({ label: s, value: s }))])

async function save() {
  saving.value = true
  const body = {
    name: form.name, cron: form.cron, tz: form.tz, action: form.action, enabled: form.enabled,
    params: {
      ...(form.service !== DEFAULT && !isBackup.value ? { service: form.service } : {}),
      ...(form.action === 'command' ? { command: form.command } : {}),
      ...(isBackup.value && form.keepLast ? { retention: { keepLast: form.keepLast } } : {}),
      ...(isBackup.value && form.offsite ? { offsite: true } : {})
    }
  }
  try {
    await $fetch(editing.value ? `${base}/${editing.value}` : base, { method: editing.value ? 'PATCH' : 'POST', body })
    open.value = false
    await refresh()
  } catch (e) {
    toast.add({ title: t('sched.saveFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    saving.value = false
  }
}

async function setEnabled(s: Schedule, enabled: boolean) {
  try {
    await $fetch(`${base}/${s.id}`, { method: 'PATCH', body: { enabled } })
    await refresh()
  } catch (e) {
    toast.add({ title: t('sched.updateFailed'), description: errorMessage(e), color: 'error' })
  }
}
async function runNow(s: Schedule) {
  try {
    emit('ran', await $fetch<JobRun>(`${base}/${s.id}/run`, { method: 'POST' }))
    await refresh()
  } catch (e) {
    toast.add({ title: t('sched.notStarted', { name: s.name }), description: errorMessage(e), color: 'error' })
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
    toast.add({ title: t('stack.deleteFailed'), description: errorMessage(e), color: 'error' })
  }
}

function describe(s: Schedule) {
  if (s.action === 'command') return `${s.params.service ?? props.primaryService ?? '?'} > ${s.params.command}`
  if (s.action === 'restart') return s.params.service ? `restart ${s.params.service}` : t('sched.restartAll')
  if (s.action.startsWith('backup_')) {
    const what = s.action === 'backup_files' ? 'volumes/ → tar.gz' : 'pg_dump'
    const keep = s.params.retention?.keepLast ? ` · ${t('sched.keepN', { n: s.params.retention.keepLast })}` : ''
    return `${what}${keep}${s.params.offsite ? ` · ${t('backup.offsiteShort')}` : ''}`
  }
  return 'pull + up --force-recreate'
}
const menu = (s: Schedule) => [[
  { label: t('common.edit'), icon: 'i-lucide-pencil', onSelect: () => openEdit(s) },
  { label: s.enabled ? t('sched.disable') : t('sched.enable'), icon: s.enabled ? 'i-lucide-pause' : 'i-lucide-play', onSelect: () => setEnabled(s, !s.enabled) }
], [{ label: t('sched.deleteMenu'), icon: 'i-lucide-trash-2', onSelect: () => (deleting.value = s) }]]
</script>

<template>
  <div class="space-y-2 pt-2">
    <div
      v-if="!schedules.length"
      class="rounded-sm border border-dashed border-default p-6 text-center"
    >
      <p class="label-caps text-dimmed">
        {{ t('sched.none') }}
      </p>
      <p class="mt-1 text-sm text-muted">
        {{ t('sched.noneHint') }}
      </p>
      <UButton
        v-if="can('schedule:write')"
        :label="t('sched.new')"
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
        :label="t('sched.new')"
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
          :title="s.enabled ? t('common.enabled') : t('common.disabled')"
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
            <span class="label-caps me-1.5 text-dimmed">{{ t('sched.next') }}</span>
            <span :class="s.enabled ? 'text-highlighted' : 'text-dimmed'">{{ s.enabled ? timeAgo(s.nextRunAt) : t('sched.off') }}</span>
          </p>
          <p :title="formatDate(s.lastRunAt)">
            <span class="label-caps me-1.5 text-dimmed">{{ t('sched.last') }}</span>
            <span class="text-muted">{{ timeAgo(s.lastRunAt) }}</span>
          </p>
        </div>
        <div class="ms-auto flex items-center gap-1">
          <UButton
            v-if="can('schedule:run')"
            :label="t('sched.runNow')"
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
              :aria-label="t('common.more', { name: s.name })"
            />
          </UDropdownMenu>
        </div>
      </li>
    </ul>

    <UModal
      v-model:open="open"
      :title="editing ? t('sched.edit') : t('sched.new')"
    >
      <template #body>
        <form
          id="schedule-form"
          class="space-y-4"
          @submit.prevent="save"
        >
          <UFormField
            :label="t('common.name')"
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
            :label="t('sched.action')"
            required
          >
            <USelect
              v-model="form.action"
              :items="ACTIONS"
              class="w-full"
            />
          </UFormField>
          <UFormField
            v-if="form.action !== 'redeploy' && !isBackup"
            :label="t('sched.service')"
          >
            <USelect
              v-model="form.service"
              :items="serviceItems"
              class="w-full"
            />
          </UFormField>
          <UFormField
            v-if="form.action === 'command'"
            :label="t('sched.command')"
            required
            :help="t('sched.commandHelp')"
          >
            <UInput
              v-model="form.command"
              :placeholder="t('sched.commandPlaceholder')"
              class="w-full"
              :ui="{ base: 'font-mono' }"
            />
          </UFormField>
          <UFormField
            v-if="isBackup"
            :label="t('sched.keepLast')"
            :help="t('sched.keepLastHelp')"
          >
            <UInputNumber
              v-model="form.keepLast"
              :min="1"
              :max="1000"
              class="w-40"
            />
          </UFormField>
          <UCheckbox
            v-if="isBackup"
            v-model="form.offsite"
            :label="t('backup.alsoOffsite')"
          />
          <div class="grid gap-4 sm:grid-cols-[1fr_12rem]">
            <UFormField
              :label="t('sched.cron')"
              required
              :error="cronError ?? undefined"
              :help="t('sched.cronHelp')"
            >
              <UInput
                v-model="form.cron"
                class="w-full"
                :ui="{ base: 'font-mono' }"
              />
            </UFormField>
            <UFormField
              :label="t('sched.tz')"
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
              {{ t('sched.preview') }}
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
            :label="t('common.enabled')"
          />
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="t('common.cancel')"
            color="neutral"
            variant="ghost"
            @click="open = false"
          />
          <UButton
            type="submit"
            form="schedule-form"
            :label="editing ? t('common.save') : t('common.create')"
            :loading="saving"
            :disabled="!form.name || !!cronError || (form.action === 'command' && !form.command)"
          />
        </div>
      </template>
    </UModal>

    <UModal
      :open="!!deleting"
      :title="t('sched.deleteTitle', { name: deleting?.name })"
      :description="t('sched.deleteHint')"
      @update:open="(v) => { if (!v) deleting = null }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="t('common.cancel')"
            color="neutral"
            variant="ghost"
            @click="deleting = null"
          />
          <UButton
            :label="t('common.delete')"
            color="error"
            @click="remove"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
