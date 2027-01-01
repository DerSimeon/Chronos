<script setup lang="ts">
import type { TableColumn, TabsItem } from '@nuxt/ui'

const route = useRoute()
const toast = useToast()
const id = route.params.id as string
const { can } = useScopes()
const { t } = useI18n()

const { data: stack, refresh: refreshStack } = await useFetch<Stack>(`/api/v1/stacks/${id}`)
const { data: containers, refresh: refreshPs, status: psStatus } = await useFetch<Container[]>(`/api/v1/stacks/${id}/ps`, { default: () => [] })
// Keeps the status pill and services table live.
onMounted(() => {
  const timer = setInterval(() => void refreshPs(), 5000)
  onBeforeUnmount(() => clearInterval(timer))
})
const { data: runs, refresh: refreshRuns } = await useFetch<JobRun[]>(`/api/v1/stacks/${id}/runs`, { default: () => [] })
const { data: template } = await useFetch<Template | null>(() => `/api/v1/templates/${stack.value?.templateSlug}`, {
  immediate: !!stack.value?.templateSlug, watch: false, default: () => null
})

// Template settings
// The template's compose changed since this stack last saved its settings (saving copies the current one over).
const templateUpdated = computed(() => !!template.value && !!stack.value && template.value.compose !== stack.value.compose)
const values = ref<TemplateValues>(template.value ? templateValues(template.value, stack.value?.vars) : {})
const valueIssues = ref<LintIssue[]>([])
async function saveValues() {
  valueIssues.value = []
  try {
    stack.value = await $fetch<Stack>(`/api/v1/stacks/${id}/values`, { method: 'PUT', body: values.value })
    values.value = templateValues(template.value!, stack.value.vars)
    toast.add({ title: t('stack.settingsSaved'), description: t('stack.applyHint'), color: 'success' })
  } catch (e) {
    valueIssues.value = lintIssues(e)
    if (!valueIssues.value.length) toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  }
}
async function eject() {
  try {
    await $fetch(`/api/v1/stacks/${id}/eject`, { method: 'POST' })
    await refreshStack()
    template.value = null
    vars.value = structuredClone(toRaw(stack.value?.vars ?? []))
    toast.add({ title: t('stack.ejected'), description: t('stack.ejectedHint'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.ejectFailed'), description: errorMessage(e), color: 'error' })
  }
}

// Live run output modal
const activeRun = ref<string | null>(null)
// Remounts console/stats after up/redeploy: the container was replaced and the streams ended.
const consoleKey = ref(0)
async function onRunFinished(run: JobRun) {
  consoleKey.value++
  toast.add({ title: t('stack.runResult', { action: t(`action.${run.action}`), status: t(`run.${run.status}`) }), color: run.status === 'success' ? 'success' : 'error' })
  await Promise.all([refreshPs(), refreshRuns()])
}

async function stackAction(action: 'up' | 'down' | 'pull' | 'redeploy') {
  try {
    const run = await $fetch<JobRun>(`/api/v1/stacks/${id}/${action}`, { method: 'POST' })
    activeRun.value = run.id
    await refreshRuns()
  } catch (e) {
    toast.add({ title: t('stack.startFailed', { action: t(`action.${action}`) }), description: errorMessage(e), color: 'error' })
  }
}

const pending = ref<string | null>(null)
async function serviceAction(service: string, action: 'start' | 'stop' | 'restart' | 'kill') {
  pending.value = `${service}:${action}`
  try {
    const r = await $fetch<{ ok: true } | JobRun>(`/api/v1/stacks/${id}/services/${encodeURIComponent(service)}/${action}`, { method: 'POST' })
    if ('status' in r) activeRun.value = r.id // with a restart backup it runs as a job
    else toast.add({ title: t('stack.serviceDone', { service, action: t(`action.${action}`) }), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.serviceFailed', { service, action: t(`action.${action}`) }), description: errorMessage(e), color: 'error' })
  } finally {
    pending.value = null
    await refreshPs()
  }
}

async function killStack() {
  const names = { service: t('stack.allServices'), action: t('action.kill') }
  try {
    await $fetch(`/api/v1/stacks/${id}/kill`, { method: 'POST' })
    toast.add({ title: t('stack.serviceDone', names), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.serviceFailed', names), description: errorMessage(e), color: 'error' })
  } finally {
    await refreshPs()
  }
}

const logsFor = ref<string | null>(null)

// Compose editor
async function setStaging(enabled: boolean) {
  try {
    stack.value = await $fetch<Stack>(`/api/v1/stacks/${id}/staging`, { method: 'PUT', body: { enabled } })
  } catch (e) {
    toast.add({ title: t('stack.staging.failed'), description: errorMessage(e), color: 'error' })
  }
}
const recipients = ref((stack.value?.backupRecipients ?? []).join('\n'))
async function saveRecipients() {
  try {
    const list = recipients.value.split('\n').map(l => l.trim()).filter(Boolean)
    stack.value = await $fetch<Stack>(`/api/v1/stacks/${id}/backup-recipients`, { method: 'PUT', body: { recipients: list } })
    recipients.value = stack.value.backupRecipients.join('\n')
    toast.add({ title: t('stack.recipients.saved'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.recipients.failed'), description: errorMessage(e), color: 'error' })
  }
}
const newName = ref(stack.value?.name ?? '')
async function rename() {
  try {
    stack.value = await $fetch<Stack>(`/api/v1/stacks/${id}/name`, { method: 'PUT', body: { name: newName.value } })
    toast.add({ title: t('stack.rename.saved'), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.rename.failed'), description: errorMessage(e), color: 'error' })
  }
}
const composeText = ref(stack.value?.compose ?? '')
const composeIssues = ref<LintIssue[]>([])
async function saveCompose() {
  composeIssues.value = []
  try {
    await $fetch(`/api/v1/stacks/${id}`, { method: 'PATCH', body: { compose: composeText.value } })
    toast.add({ title: t('stack.composeSaved'), description: t('stack.applyHint'), color: 'success' })
    await refreshStack()
  } catch (e) {
    composeIssues.value = lintIssues(e)
    if (!composeIssues.value.length) toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  }
}

// Variables editor
const vars = ref<StackVar[]>(structuredClone(toRaw(stack.value?.vars ?? [])))
const varIssues = ref<LintIssue[]>([])
async function saveVars() {
  varIssues.value = []
  try {
    vars.value = await $fetch<StackVar[]>(`/api/v1/stacks/${id}/vars`, { method: 'PUT', body: varsPayload(vars.value) })
    toast.add({ title: t('stack.varsSaved'), description: t('stack.applyHint'), color: 'success' })
  } catch (e) {
    varIssues.value = lintIssues(e)
    if (!varIssues.value.length) toast.add({ title: t('stack.saveFailed'), description: errorMessage(e), color: 'error' })
  }
}

// Delete
const deleteOpen = ref(false)
const purge = ref(false)
const deleting = ref(false)
async function remove() {
  deleting.value = true
  try {
    await $fetch(`/api/v1/stacks/${id}`, { method: 'DELETE', query: { purge: String(purge.value) } })
    toast.add({ title: t('stack.deleted', { name: stack.value?.name ?? '' }), color: 'success' })
    await navigateTo('/stacks')
  } catch (e) {
    toast.add({ title: t('stack.deleteFailed'), description: errorMessage(e), color: 'error' })
  } finally {
    deleting.value = false
  }
}

// Same key as DatabasesPanel's fetch: one request decides whether the tab shows and fills it.
const { data: pgInfo } = await useFetch<{ available: boolean }>(`/api/v1/stacks/${id}/pg`, { key: `pg-${id}`, immediate: can('database:read') })

const tabs = computed<TabsItem[]>(() => [
  ...(stack.value?.primaryService ? [{ label: t('tab.console'), slot: 'console' as const, value: 'console' }] : []),
  ...(can('server:files:read') ? [{ label: t('tab.files'), slot: 'files' as const, value: 'files' }] : []),
  { label: t('tab.services'), slot: 'services' as const, value: 'services' },
  { label: t('tab.configuration'), slot: 'configuration' as const, value: 'configuration' },
  ...(can('database:read') && pgInfo.value?.available ? [{ label: t('tab.databases'), slot: 'databases' as const, value: 'databases' }] : []),
  ...(can('schedule:read') ? [{ label: t('tab.schedules'), slot: 'schedules' as const, value: 'schedules' }] : [{ label: t('tab.runs'), slot: 'schedules' as const, value: 'schedules' }]),
  ...(can('backup:read') ? [{ label: t('tab.backups'), slot: 'backups' as const, value: 'backups' }] : [])
])
const tab = ref(String(route.query.tab ?? tabs.value[0]!.value))

const primary = computed(() => containers.value.find(c => c.service === stack.value?.primaryService) ?? containers.value[0])
const uptime = computed(() => /^Up (?:About )?(.+?)(?: \(|$)/.exec(primary.value?.status ?? '')?.[1] ?? '—')
const ports = computed(() => stackPorts(containers.value))

const { data: schedules } = await useFetch<{ id: string, name: string, enabled: boolean, nextRunAt: string | null }[]>(`/api/v1/stacks/${id}/schedules`, {
  default: () => [], immediate: can('schedule:read')
})
const nextUp = computed(() => schedules.value.filter(s => s.enabled && s.nextRunAt).sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!)).slice(0, 3))

const containerColumns = computed<TableColumn<Container>[]>(() => [
  { accessorKey: 'service', header: t('stack.col.service') },
  { accessorKey: 'state', header: t('stack.col.state') },
  { accessorKey: 'image', header: t('stack.col.image'), meta: wideOnly },
  { id: 'ports', header: t('stack.col.ports'), meta: wideOnly },
  { id: 'actions' }
])
const runColumns = computed<TableColumn<JobRun>[]>(() => [
  { accessorKey: 'startedAt', header: t('stack.col.started') },
  { accessorKey: 'action', header: t('stack.col.action') },
  { accessorKey: 'status', header: t('stack.col.status') },
  { accessorKey: 'actorName', header: t('stack.col.by'), meta: wideOnly },
  { id: 'actions' }
])
const runTone = { running: 'text-info', success: 'text-success', failed: 'text-error', skipped: 'text-warning' } as const
const serviceNames = computed(() => [...new Set(containers.value.map(c => c.service))].sort())
async function onScheduleRan(run: JobRun) {
  activeRun.value = run.id
  await refreshRuns()
}
const lamp = computed(() => stackLamp(containers.value))
const issues = computed(() => stackIssues(containers.value))
const running = computed(() => lamp.value !== 'off')
const moreActions = computed(() => [
  ...(can('stack:deploy')
    ? [[
        { label: running.value ? t('stack.upApply') : t('action.up'), icon: 'i-lucide-play', onSelect: () => stackAction('up') },
        { label: t('stack.pull'), icon: 'i-lucide-download', onSelect: () => stackAction('pull') },
        { label: t('action.redeploy'), icon: 'i-lucide-rotate-cw', onSelect: () => stackAction('redeploy') }
      ]]
    : []),
  ...(can('server:power') ? [[{ label: t('stack.killAll'), icon: 'i-lucide-zap-off', disabled: !running.value, onSelect: killStack }]] : []),
  ...(can('stack:delete') ? [[{ label: t('stack.deleteMenu'), icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => (deleteOpen.value = true) }]] : [])
])
const composeLines = computed(() => composeText.value.split('\n').length)
</script>

<template>
  <UDashboardPanel id="stack">
    <template #header>
      <div class="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 pt-6 sm:px-7">
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <div class="flex flex-wrap items-center gap-3">
            <h1 class="truncate font-mono text-[22px] font-semibold text-highlighted">
              {{ stack?.name }}
            </h1>
            <span
              class="inline-flex h-6 items-center gap-1.5 rounded-full border border-default px-2.5 text-xs"
              :class="lampText[lamp]"
            >
              <span
                class="size-1.5 rounded-full"
                :class="lampTone[lamp].lamp"
              />{{ t(`lamp.${lamp}`) }}
            </span>
            <span
              v-if="stack?.unsafe"
              class="text-xs text-warning"
            >{{ t('stack.unsafe') }}</span>
          </div>
          <p class="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
            <span>{{ t('stack.metaTemplate') }} <span class="text-toned">{{ template?.slug ?? t('stacks.raw') }}</span></span>
            <span v-if="ports.length">{{ t('stack.metaPorts') }} <span class="font-mono text-toned">{{ ports.join(' ') }}</span></span>
            <span v-if="running">{{ t('stack.metaUptime') }} <span class="font-mono text-toned">{{ uptime }}</span></span>
            <span>{{ t('stack.metaProject') }} <span class="font-mono text-toned">chr-{{ stack?.slug }}</span></span>
          </p>
        </div>
        <div
          v-if="can('stack:deploy') || can('stack:delete') || can('server:power')"
          role="group"
          :aria-label="t('stack.power')"
          class="flex items-center gap-1.5"
        >
          <template v-if="can('stack:deploy')">
            <UButton
              :label="t('stack.start')"
              icon="i-lucide-play"
              :color="running ? 'neutral' : 'primary'"
              :variant="running ? 'outline' : 'solid'"
              :disabled="running"
              @click="stackAction('up')"
            />
            <UButton
              :label="t('action.redeploy')"
              icon="i-lucide-rotate-cw"
              color="neutral"
              variant="outline"
              :disabled="!running"
              @click="stackAction('redeploy')"
            />
            <UButton
              :label="t('stack.stop')"
              icon="i-lucide-square"
              color="neutral"
              variant="outline"
              :disabled="!running"
              @click="stackAction('down')"
            />
          </template>
          <UDropdownMenu
            :items="moreActions"
            :content="{ align: 'end' }"
          >
            <UButton
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="outline"
              :aria-label="t('stack.more')"
            />
          </UDropdownMenu>
        </div>
      </div>
    </template>

    <template #body>
      <ul
        v-if="issues.length"
        :aria-label="t('reason.title')"
        class="card shrink-0 divide-y divide-muted"
      >
        <li
          v-for="i in issues"
          :key="i.container.name"
          class="flex items-center gap-3 px-4 py-2.5 text-[13px]"
        >
          <span
            class="size-2 shrink-0 rounded-full"
            :class="lampTone[i.lamp].lamp"
          />
          <span class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span class="font-mono text-highlighted">{{ i.container.service }}</span>
            <span :class="lampText[i.lamp]">{{ lampReason(t, i.container) }}</span>
            <span class="font-mono text-xs text-muted">{{ i.container.status }}</span>
          </span>
          <UButton
            :label="t('stack.logs')"
            :aria-label="t('stack.logsTitle', { service: i.container.service })"
            color="neutral"
            variant="outline"
            size="xs"
            @click="logsFor = i.container.service"
          />
        </li>
      </ul>
      <UTabs
        v-model="tab"
        :items="tabs"
        variant="link"
        class="w-full"
        :ui="{ list: 'overflow-x-auto overflow-y-hidden flex-nowrap border-default [scrollbar-width:none]', trigger: 'shrink-0 px-3' }"
      >
        <template #console>
          <div
            :key="consoleKey"
            class="grid gap-4 pt-3 lg:h-[calc(100dvh-19rem)] lg:grid-cols-[minmax(0,1fr)_16rem]"
          >
            <ServiceLogs
              :stack-id="id"
              :service="stack!.primaryService!"
              :console="can('server:console')"
            />
            <div class="flex flex-col gap-4 self-start">
              <ServiceStats
                class="card p-4"
                :stack-id="id"
                :service="stack!.primaryService!"
              />
              <div
                v-if="can('schedule:read')"
                class="card p-4"
              >
                <div class="mb-2 flex items-center justify-between">
                  <h2 class="text-sm font-semibold text-highlighted">
                    {{ t('stack.nextUp') }}
                  </h2>
                  <button
                    type="button"
                    class="text-xs text-primary"
                    @click="tab = 'schedules'"
                  >
                    {{ t('stack.schedulesLink') }}
                  </button>
                </div>
                <p
                  v-for="s in nextUp"
                  :key="s.id"
                  class="flex justify-between gap-2 py-1 text-[13px]"
                >
                  <span class="truncate">{{ s.name }}</span>
                  <span
                    class="font-mono text-xs text-muted"
                    :title="formatDate(s.nextRunAt!)"
                  >{{ timeAgo(s.nextRunAt!) }}</span>
                </p>
                <p
                  v-if="!nextUp.length"
                  class="text-[13px] text-muted"
                >
                  {{ t('stack.noNext') }}
                </p>
              </div>
            </div>
          </div>
        </template>

        <template #files>
          <FileManager
            class="pt-3"
            :stack-id="id"
            :can-write="can('server:files:write')"
            :staging="stack?.staging"
            :config-files="template?.configFiles"
          />
        </template>

        <template #services>
          <div class="flex flex-col gap-3 pt-3">
            <div class="flex flex-wrap justify-end gap-1.5">
              <template v-if="can('stack:deploy')">
                <UButton
                  icon="i-lucide-download"
                  :label="t('stack.pull')"
                  color="neutral"
                  variant="outline"
                  size="sm"
                  @click="stackAction('pull')"
                />
                <UButton
                  icon="i-lucide-rotate-cw"
                  :label="t('action.redeploy')"
                  color="neutral"
                  variant="outline"
                  size="sm"
                  @click="stackAction('redeploy')"
                />
              </template>
              <UButton
                icon="i-lucide-refresh-cw"
                :label="t('stack.refresh')"
                color="neutral"
                variant="ghost"
                size="sm"
                :loading="psStatus === 'pending'"
                @click="() => refreshPs()"
              />
            </div>
            <UTable
              :data="containers"
              :columns="containerColumns"
            >
              <template #state-cell="{ row }">
                <span
                  class="flex items-center gap-2"
                  :title="row.original.status"
                >
                  <span
                    class="size-2 rounded-full"
                    :class="lampTone[lampState(row.original)].lamp"
                  />
                  <span
                    class="font-mono text-xs"
                    :class="lampText[lampState(row.original)]"
                  >{{ shortStatus(row.original) }}</span>
                </span>
              </template>
              <template #service-cell="{ row }">
                <span class="font-mono text-highlighted">{{ row.original.service }}</span>
              </template>
              <template #image-cell="{ row }">
                <span class="font-mono text-xs text-muted">{{ row.original.image }}</span>
              </template>
              <template #ports-cell="{ row }">
                <span
                  v-for="p in row.original.ports"
                  :key="`${p.host}:${p.published}`"
                  class="me-2 font-mono text-xs"
                >{{ p.host }}:{{ p.published }}→{{ p.target }}/{{ p.protocol }}</span>
              </template>
              <template #actions-cell="{ row }">
                <div class="flex justify-end gap-1">
                  <UButton
                    :label="t('stack.logs')"
                    color="neutral"
                    variant="outline"
                    size="xs"
                    @click="logsFor = row.original.service"
                  />
                  <template v-if="can('server:power')">
                    <UButton
                      v-for="a in (['start', 'restart', 'stop', 'kill'] as const)"
                      :key="a"
                      :label="t(`action.${a}`)"
                      color="neutral"
                      variant="outline"
                      size="xs"
                      :loading="pending === `${row.original.service}:${a}`"
                      :disabled="!!pending"
                      @click="serviceAction(row.original.service, a)"
                    />
                  </template>
                </div>
              </template>
              <template #empty>
                <div class="py-6 text-center text-muted">
                  {{ t('stack.noContainers') }}
                </div>
              </template>
            </UTable>
          </div>
        </template>

        <template #configuration>
          <div class="flex max-w-4xl flex-col gap-4 pt-3">
            <DeckPanel
              v-if="template"
              :title="t('stack.templateSettings')"
            >
              <div class="flex flex-col gap-4">
                <UAlert
                  v-if="templateUpdated"
                  icon="i-lucide-refresh-cw"
                  color="info"
                  variant="subtle"
                  :title="t('stack.templateUpdated')"
                  :description="t('stack.templateUpdatedHint')"
                />
                <TemplateForm
                  v-model="values"
                  :template="template"
                  :issues="valueIssues"
                  editing
                />
                <LintIssues :issues="valueIssues.filter(i => !template!.variables.some(v => v.key === i.path))" />
                <UButton
                  v-if="can('stack:edit')"
                  :label="t('stack.saveSettings')"
                  class="self-start"
                  @click="saveValues"
                />
              </div>
            </DeckPanel>
            <DeckPanel
              v-else
              :title="t('stack.variablesSection')"
            >
              <div class="flex flex-col gap-3">
                <VarsEditor v-model="vars" />
                <LintIssues :issues="varIssues" />
                <UButton
                  v-if="can('stack:edit')"
                  :label="t('stack.saveVars')"
                  class="self-start"
                  @click="saveVars"
                />
              </div>
            </DeckPanel>

            <DeckPanel
              v-if="stack && can('stack:edit')"
              :title="t('stack.rename.title')"
            >
              <form
                class="flex flex-wrap items-end gap-2"
                @submit.prevent="rename"
              >
                <UFormField
                  :label="t('stack.rename.label')"
                  :hint="t('stack.rename.hint', { slug: stack.slug })"
                  class="min-w-64 flex-1"
                >
                  <UInput
                    v-model="newName"
                    maxlength="64"
                    class="w-full"
                  />
                </UFormField>
                <UButton
                  type="submit"
                  :label="t('stack.rename.save')"
                  :disabled="!newName.trim() || newName.trim() === stack.name"
                />
              </form>
            </DeckPanel>

            <DeckPanel
              v-if="stack"
              :title="t('stack.staging.title')"
            >
              <USwitch
                :model-value="stack.staging"
                :label="t('stack.staging.label')"
                :description="t('stack.staging.hint')"
                :disabled="!can('stack:edit')"
                @update:model-value="setStaging"
              />
            </DeckPanel>

            <DeckPanel
              v-if="stack"
              :title="t('stack.recipients.title')"
            >
              <form
                class="flex flex-col gap-2"
                @submit.prevent="saveRecipients"
              >
                <UFormField
                  :label="t('stack.recipients.label')"
                  :description="t('stack.recipients.hint')"
                >
                  <UTextarea
                    v-model="recipients"
                    :rows="2"
                    autoresize
                    placeholder="age1…"
                    :disabled="!can('stack:edit')"
                    class="w-full font-mono"
                  />
                </UFormField>
                <UButton
                  v-if="can('stack:edit')"
                  type="submit"
                  :label="t('common.save')"
                  class="self-start"
                />
              </form>
            </DeckPanel>

            <ResourcesPanel
              v-if="stack"
              :stack="stack"
              @saved="(s) => (stack = s)"
            />

            <PortsPanel
              v-if="stack"
              :stack="stack"
              @saved="(s) => (stack = s)"
            />

            <EnvPanel
              v-if="stack"
              :stack="stack"
              @saved="(s) => (stack = s)"
            />

            <NetworksPanel
              v-if="stack && can('network:read')"
              :stack="stack"
              @saved="(s) => (stack = s)"
            />

            <SecretSharingPanel
              v-if="stack"
              :stack="stack"
            />

            <DeckPanel :title="t('stack.composeSection')">
              <div class="flex flex-col gap-3">
                <div
                  v-if="template"
                  class="flex flex-wrap items-center gap-3 rounded-[10px] border border-[#5C4716] bg-[#2A2110] px-3.5 py-2.5 text-[13px] text-[#F0CF7A]"
                >
                  <UIcon
                    name="i-lucide-lock"
                    class="size-4"
                  />
                  <span class="font-semibold">{{ t('stack.managed') }}</span>
                  <span>{{ t('stack.managedHint') }}</span>
                  <UButton
                    v-if="can('stack:edit')"
                    :label="t('stack.eject')"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    class="ms-auto"
                    @click="eject"
                  />
                </div>
                <div class="flex max-h-[60dvh] overflow-auto rounded-lg border border-default bg-[#080A0E] font-mono text-[13px] leading-5">
                  <pre
                    class="sticky left-0 shrink-0 select-none border-e border-default bg-[#080A0E] px-2 py-2 text-right text-dimmed"
                    aria-hidden="true"
                  >{{ Array.from({ length: composeLines }, (_, i) => i + 1).join('\n') }}</pre>
                  <textarea
                    v-model="composeText"
                    :rows="composeLines"
                    wrap="off"
                    spellcheck="false"
                    aria-label="compose.yml"
                    class="min-w-0 flex-1 resize-none overflow-hidden bg-transparent px-3 py-2 text-highlighted outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary disabled:text-toned"
                    :disabled="!can('stack:edit') || !!template"
                  />
                </div>
                <LintIssues :issues="composeIssues" />
                <UButton
                  v-if="can('stack:edit') && !template"
                  :label="t('stack.saveCompose')"
                  class="self-start"
                  :disabled="composeText === stack?.compose"
                  @click="saveCompose"
                />
              </div>
            </DeckPanel>
          </div>
        </template>

        <template #databases>
          <div class="flex max-w-4xl flex-col gap-4 pt-3">
            <DatabasesPanel
              v-if="stack"
              :stack="stack"
            />
          </div>
        </template>

        <template #schedules>
          <div class="flex flex-col gap-4 pt-3">
            <ScheduleManager
              v-if="can('schedule:read')"
              :stack-id="id"
              :services="serviceNames"
              :primary-service="stack?.primaryService ?? null"
              @ran="onScheduleRan"
            />
            <DeckPanel :title="t('stack.runHistory')">
              <UTable
                :data="runs"
                :columns="runColumns"
              >
                <template #startedAt-cell="{ row }">
                  <span
                    class="font-mono text-xs"
                    :title="timeAgo(row.original.startedAt)"
                  >{{ formatDate(row.original.startedAt) }}</span>
                </template>
                <template #action-cell="{ row }">
                  <span class="font-mono">{{ t(`action.${row.original.action}`) }}</span>
                </template>
                <template #status-cell="{ row }">
                  <span :class="runTone[row.original.status]">{{ t(`run.${row.original.status}`) }}<template v-if="row.original.exitCode"> · {{ row.original.exitCode }}</template></span>
                </template>
                <template #actorName-cell="{ row }">
                  <span class="font-mono text-xs">
                    <span
                      v-if="row.original.trigger === 'schedule'"
                      class="me-1.5 text-dimmed"
                    >{{ t('stack.sched') }}</span>{{ row.original.actorName }}
                  </span>
                </template>
                <template #actions-cell="{ row }">
                  <UButton
                    :label="t('stack.output')"
                    color="neutral"
                    variant="outline"
                    size="xs"
                    @click="activeRun = row.original.id"
                  />
                </template>
              </UTable>
            </DeckPanel>
          </div>
        </template>

        <template #backups>
          <BackupManager
            :stack-id="id"
            @ran="onScheduleRan"
          />
        </template>
      </UTabs>

      <UModal
        :open="!!activeRun"
        :title="t('stack.runOutput')"
        :ui="{ content: 'max-w-4xl' }"
        @update:open="(v) => { if (!v) activeRun = null }"
      >
        <template #body>
          <RunOutput
            v-if="activeRun"
            :run-id="activeRun"
            @finished="onRunFinished"
          />
        </template>
      </UModal>

      <UModal
        :open="!!logsFor"
        :title="t('stack.logsTitle', { service: logsFor })"
        :ui="{ content: 'max-w-5xl' }"
        @update:open="(v) => { if (!v) logsFor = null }"
      >
        <template #body>
          <ServiceLogs
            v-if="logsFor"
            :stack-id="id"
            :service="logsFor"
          />
        </template>
      </UModal>

      <UModal
        v-model:open="deleteOpen"
        :title="t('stack.deleteTitle', { name: stack?.name })"
        :description="t('stack.deleteDescription')"
      >
        <template #body>
          <UCheckbox
            v-model="purge"
            :label="t('stack.purge')"
          />
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton
              :label="t('common.cancel')"
              color="neutral"
              variant="ghost"
              @click="deleteOpen = false"
            />
            <UButton
              :label="t('stack.deleteConfirm')"
              color="error"
              :loading="deleting"
              @click="remove"
            />
          </div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
