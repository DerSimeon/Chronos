<script setup lang="ts">
/**
 * Annunciator strip: one lit tile per service, plus the stack's host ports.
 * A tile is outlined when nominal and fills with its colour on caution/fault, like a cockpit warning panel.
 */
const props = defineProps<{ containers: Container[], ports?: { key: string, port: number, protocol: string }[] }>()

const { t } = useI18n()
const tone = lampTone

const tiles = computed(() => props.containers.map(c => ({ c, state: lampState(c) })))
</script>

<template>
  <div class="flex flex-wrap gap-1.5">
    <div
      v-for="{ c, state } in tiles"
      :key="c.name"
      class="flex min-w-36 items-center gap-2 rounded-sm border px-2.5 py-1.5"
      :class="tone[state].tile"
      :title="`${c.service}: ${c.status}`"
    >
      <span
        class="size-2 shrink-0 rounded-full"
        :class="tone[state].lamp"
      />
      <span
        class="label-caps"
        :class="tone[state].text"
      >{{ c.service }}</span>
      <span class="ms-auto font-mono text-xs text-muted">{{ shortStatus(c) }}</span>
    </div>
    <div
      v-if="!containers.length"
      class="flex min-w-36 items-center gap-2 rounded-sm border border-dashed border-default px-2.5 py-1.5"
    >
      <span class="size-2 rounded-full bg-(--ui-text-dimmed)" />
      <span class="label-caps text-muted">{{ t('strip.down') }}</span>
    </div>
    <div
      v-for="p in ports ?? []"
      :key="p.key"
      class="flex items-center gap-2 rounded-sm border border-default px-2.5 py-1.5"
    >
      <span class="label-caps text-muted">{{ p.protocol }}</span>
      <span class="font-mono text-xs text-highlighted">{{ p.port }}</span>
    </div>
  </div>
</template>
