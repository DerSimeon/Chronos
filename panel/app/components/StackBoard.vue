<script setup lang="ts">
/**
 * Strip board: one row per stack with its lamp, status code, ports and template. Off-nominal rows
 * take the annunciator fill. Up/Down on the row for users who may deploy.
 */
type Row = { stack: Stack, containers: Container[], lamp: Lamp }
defineProps<{ rows: Row[], compact?: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const { can } = useScopes()
const toast = useToast()
const { t } = useI18n()

function primary(r: Row) {
  return r.containers.find(c => c.service === r.stack.primaryService) ?? r.containers[0]
}
function statusCode(r: Row) {
  const p = primary(r)
  return p ? shortStatus(p) : 'DOWN'
}
const ports = (r: Row) =>
  [...new Set(r.containers.flatMap(c => c.ports.map(p => `${p.published}/${p.protocol}`)))]

const busy = ref<string | null>(null)
async function power(r: Row, action: 'up' | 'down') {
  busy.value = r.stack.id
  try {
    await $fetch(`/api/v1/stacks/${r.stack.id}/${action}`, { method: 'POST' })
    toast.add({ title: t('board.started', { name: r.stack.name, action }), color: 'info' })
    setTimeout(() => emit('changed'), 3000)
  } catch (e) {
    toast.add({ title: t('board.failed', { action }), description: errorMessage(e), color: 'error' })
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <div class="overflow-hidden rounded-sm border border-default">
    <div class="hidden h-7 grid-cols-[1.25rem_minmax(0,1.5fr)_6.5rem_minmax(0,1fr)_8rem_4.5rem] items-center gap-3 border-b border-default bg-muted px-3 label-caps text-muted md:grid">
      <span /><span>{{ t('board.stack') }}</span><span>{{ t('board.status') }}</span><span>{{ t('board.ports') }}</span><span>{{ t('board.source') }}</span><span />
    </div>
    <div
      v-for="r in rows"
      :key="r.stack.id"
      class="group relative grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-3 border-b border-default px-3 last:border-b-0 hover:bg-elevated/60 md:grid-cols-[1.25rem_minmax(0,1.5fr)_6.5rem_minmax(0,1fr)_8rem_4.5rem]"
      :class="[compact ? 'h-9' : 'h-11', r.lamp === 'caution' || r.lamp === 'fault' ? lampTone[r.lamp].tile : '']"
    >
      <span
        class="size-2 rounded-full"
        :class="lampTone[r.lamp].lamp"
      />
      <NuxtLink
        :to="`/stacks/${r.stack.id}`"
        class="min-w-0 outline-none after:absolute after:inset-0 focus-visible:after:ring-1 focus-visible:after:ring-inset focus-visible:after:ring-primary"
      >
        <span class="block truncate font-mono text-[13px] text-highlighted">{{ r.stack.name }}</span>
        <span
          v-if="!compact"
          class="block truncate font-mono text-[11px] text-dimmed"
        >chr-{{ r.stack.slug }}</span>
      </NuxtLink>
      <span
        class="font-mono text-xs"
        :class="r.lamp === 'off' ? 'text-muted' : lampTone[r.lamp].text"
      >{{ statusCode(r) }}</span>
      <span class="hidden truncate font-mono text-xs text-toned md:block">{{ ports(r).join('  ') || '—' }}</span>
      <span class="hidden truncate font-mono text-xs text-muted md:block">
        {{ r.stack.templateSlug ?? 'compose' }}<span
          v-if="r.stack.unsafe"
          class="ms-1.5 text-warning"
        >UNSAFE</span>
      </span>
      <div class="relative z-10 hidden justify-end md:flex">
        <template v-if="can('stack:deploy')">
          <UButton
            v-if="r.lamp === 'off'"
            icon="i-lucide-play"
            size="xs"
            color="neutral"
            variant="ghost"
            :loading="busy === r.stack.id"
            :aria-label="t('board.upLabel', { name: r.stack.name })"
            class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            @click="power(r, 'up')"
          />
          <UButton
            v-else
            icon="i-lucide-square"
            size="xs"
            color="neutral"
            variant="ghost"
            :loading="busy === r.stack.id"
            :aria-label="t('board.downLabel', { name: r.stack.name })"
            class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            @click="power(r, 'down')"
          />
        </template>
      </div>
    </div>
    <slot
      v-if="!rows.length"
      name="empty"
    />
  </div>
</template>
