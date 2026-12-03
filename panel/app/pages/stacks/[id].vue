<script setup lang="ts">
import type { TableColumn, TabsItem } from '@nuxt/ui'

const route = useRoute()
const toast = useToast()
const id = route.params.id as string
const { can } = useScopes()
const { t } = useI18n()

const { data: stack, refresh: refreshStack } = await useFetch<Stack>(`/api/v1/stacks/${id}`)
const { data: containers, refresh: refreshPs, status: psStatus } = await useFetch<Container[]>(`/api/v1/stacks/${id}/ps`, { default: () => [] })
// Keeps the annunciator strip live.
onMounted(() => {
  const timer = setInterval(() => void refreshPs(), 5000)
  onBeforeUnmount(() => clearInterval(timer))
})
const { data: runs, refresh: refreshRuns } = await useFetch<JobRun[]>(`/api/v1/stacks/${id}/runs`, { default: () => [] })
const { data: template } = await useFetch<Template | null>(() => `/api/v1/templates/${stack.value?.templateSlug}`, {
  immediate: !!stack.value?.templateSlug, watch: false, default: () => null
})

// Template settings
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
    await $fetch(`/api/v1/stacks/${id}/services/${encodeURIComponent(service)}/${action}`, { method: 'POST' })
    toast.add({ title: t('stack.serviceDone', { service, action: t(`action.${action}`) }), color: 'success' })
  } catch (e) {
    toast.add({ title: t('stack.serviceFailed', { service, action: t(`action.${action}`) }), description: errorMessage(e), color: 'error' })
  } finally {
    pending.value = null
    await refreshPs()
  }
}

const logsFor = ref<string | null>(null)

// Compose editor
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

const tabs = computed<TabsItem[]>(() => [
  ...(stack.value?.primaryService ? [{ label: t('tab.console'), icon: 'i-lucide-terminal', slot: 'console' as const }] : []),
  { label: t('tab.services'), icon: 'i-lucide-boxes', slot: 'services' as const },
  template.value
    ? { label: t('tab.settings'), icon: 'i-lucide-sliders-horizontal', slot: 'settings' as const }
    : { label: t('tab.variables'), icon: 'i-lucide-braces', slot: 'variables' as const },
  ...(can('server:files:read') ? [{ label: t('tab.files'), icon: 'i-lucide-folder', slot: 'files' as const }] : []),
  { label: t('tab.compose'), icon: 'i-lucide-file-code', slot: 'compose' as const },
  ...(can('backup:read') ? [{ label: t('tab.backups'), icon: 'i-lucide-archive', slot: 'backups' as const }] : []),
  ...(can('schedule:read') ? [{ label: t('tab.schedules'), icon: 'i-lucide-calendar-clock', slot: 'schedules' as const }] : []),
  { label: t('tab.runs'), icon: 'i-lucide-history', slot: 'runs' as const }
])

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
const runTone = { running: 'text-info', success: 'text-muted', failed: 'text-error', skipped: 'text-warning' } as const
const serviceNames = computed(() => [...new Set(containers.value.map(c => c.service))].sort())
async function onScheduleRan(run: JobRun) {
  activeRun.value = run.id
  await refreshRuns()
}
const lamp = computed(() => stackLamp(containers.value))
const running = computed(() => lamp.value !== 'off')
const moreActions = computed(() => [
  ...(can('stack:deploy')
    ? [[
        { label: running.value ? t('stack.upApply') : t('action.up'), icon: 'i-lucide-play', onSelect: () => stackAction('up') },
        { label: t('stack.pull'), icon: 'i-lucide-download', onSelect: () => stackAction('pull') },
        { label: t('action.redeploy'), icon: 'i-lucide-rotate-cw', onSelect: () => stackAction('redeploy') }
      ]]
    : []),
  ...(can('stack:delete') ? [[{ label: t('stack.deleteMenu'), icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => (deleteOpen.value = true) }]] : [])
])
const composeLines = computed(() => composeText.value.split('\n').length)
</script>

<template>
  <UDashboardPanel id="stack">
    <template #header>
      <UDashboardNavbar :title="stack?.name ?? 'Stack'">
        <template #leading>
          <UButton
            icon="i-lucide-arrow-left"
            color="neutral"
            variant="ghost"
            to="/stacks"
            :aria-label="t('common.back')"
          />
        </template>
        <template #right>
          <span class="hidden font-mono text-xs text-muted md:inline">chr-{{ stack?.slug }}</span>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="flex flex-wrap items-start gap-x-4 gap-y-2">
        <StatusStrip
          class="min-w-0 flex-1"
          :containers="containers"
          :ports="stack?.ports"
        />
        <div
          v-if="can('stack:deploy') || can('stack:delete')"
          class="flex items-center gap-1.5"
        >
          <template v-if="can('stack:deploy')">
            <UButton
              v-if="!running"
              size="sm"
              :label="t('action.up')"
              icon="i-lucide-play"
              @click="stackAction('up')"
            />
            <template v-else>
              <UButton
                size="sm"
                :label="t('action.redeploy')"
                icon="i-lucide-rotate-cw"
                color="neutral"
                variant="outline"
                class="hidden sm:inline-flex"
                @click="stackAction('redeploy')"
              />
              <UButton
                size="sm"
                :label="t('action.down')"
                icon="i-lucide-square"
                color="neutral"
                variant="outline"
                @click="stackAction('down')"
              />
            </template>
          </template>
          <UDropdownMenu
            :items="moreActions"
            :content="{ align: 'end' }"
          >
            <UButton
              size="sm"
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="outline"
              :aria-label="t('stack.more')"
            />
          </UDropdownMenu>
        </div>
      </div>
      <p
        v-if="template || stack?.unsafe"
        class="-mt-1 flex flex-wrap items-center gap-x-4 font-mono text-xs text-muted"
      >
        <span v-if="template">template:{{ template.slug }}</span>
        <span
          v-if="stack?.unsafe"
          class="text-warning"
        >{{ t('stack.unsafe') }}</span>
      </p>

      <UTabs
        :items="tabs"
        variant="link"
        class="w-full"
        :ui="{ list: 'overflow-x-auto overflow-y-hidden flex-nowrap border-default [scrollbar-width:none]', trigger: 'shrink-0 px-3' }"
      >
        <template #console>
          <div
            :key="consoleKey"
            class="grid gap-3 pt-2 lg:h-[calc(100dvh-17rem)] lg:grid-cols-[minmax(0,1fr)_14rem]"
          >
            <ServiceLogs
              :stack-id="id"
              :service="stack!.primaryService!"
              :console="can('server:console')"
            />
            <ServiceStats
              class="self-start rounded-sm border border-default p-3"
              :stack-id="id"
              :service="stack!.primaryService!"
            />
          </div>
        </template>

        <template #settings>
          <div
            v-if="template"
            class="max-w-3xl space-y-4 pt-2"
          >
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
              @click="saveValues"
            />
          </div>
        </template>

        <template #files>
          <FileManager
            class="pt-2"
            :stack-id="id"
            :can-write="can('server:files:write')"
            :config-files="template?.configFiles"
          />
        </template>

        <template #services>
          <div class="space-y-3 pt-2">
            <div class="flex justify-end">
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
                    :class="lampTone[lampState(row.original)].text"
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
                    icon="i-lucide-scroll-text"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    @click="logsFor = row.original.service"
                  />
                  <template v-if="can('server:power')">
                    <UButton
                      v-for="a in (['start', 'stop', 'restart', 'kill'] as const)"
                      :key="a"
                      :label="t(`action.${a}`)"
                      color="neutral"
                      variant="ghost"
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
            <ResourcesPanel
              v-if="stack"
              :stack="stack"
              @saved="(s) => (stack = s)"
            />
          </div>
        </template>

        <template #backups>
          <BackupManager
            :stack-id="id"
            @ran="onScheduleRan"
          />
        </template>

        <template #compose>
          <div class="space-y-3 pt-2">
            <div
              v-if="template"
              class="flex flex-wrap items-center gap-3 rounded-sm border border-warning bg-warning/10 px-3 py-2"
            >
              <UIcon
                name="i-lucide-lock"
                class="size-4 text-warning"
              />
              <span class="label-caps text-warning">{{ t('stack.managed') }}</span>
              <span class="text-xs text-toned">{{ t('stack.managedHint') }}</span>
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
            <div class="flex max-h-[calc(100dvh-20rem)] overflow-auto rounded-sm border border-default bg-muted font-mono text-[13px] leading-5">
              <pre
                class="sticky left-0 shrink-0 select-none border-e border-default bg-muted px-2 py-2 text-right text-dimmed"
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
              :disabled="composeText === stack?.compose"
              @click="saveCompose"
            />
          </div>
        </template>

        <template #variables>
          <div class="space-y-3 pt-2">
            <VarsEditor v-model="vars" />
            <LintIssues :issues="varIssues" />
            <UButton
              v-if="can('stack:edit')"
              :label="t('stack.saveVars')"
              @click="saveVars"
            />
          </div>
        </template>

        <template #schedules>
          <ScheduleManager
            :stack-id="id"
            :services="serviceNames"
            :primary-service="stack?.primaryService ?? null"
            @ran="onScheduleRan"
          />
        </template>

        <template #runs>
          <UTable
            :data="runs"
            :columns="runColumns"
            class="pt-2"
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
              <span
                class="label-caps"
                :class="runTone[row.original.status]"
              >{{ t(`run.${row.original.status}`) }}<template v-if="row.original.exitCode"> · {{ row.original.exitCode }}</template></span>
            </template>
            <template #actorName-cell="{ row }">
              <span class="font-mono text-xs">
                <span
                  v-if="row.original.trigger === 'schedule'"
                  class="label-caps me-1.5 text-dimmed"
                >{{ t('stack.sched') }}</span>{{ row.original.actorName }}
              </span>
            </template>
            <template #actions-cell="{ row }">
              <UButton
                :label="t('stack.output')"
                color="neutral"
                variant="ghost"
                size="xs"
                @click="activeRun = row.original.id"
              />
            </template>
          </UTable>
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
