<script setup lang="ts">
/** Segmented bar (instrument tape): green, amber from 75%, red from 90%. */
const props = defineProps<{ fraction: number }>()
const SEGMENTS = 20
const f = computed(() => Math.min(1, Math.max(0, props.fraction)))
const lit = computed(() => Math.round(f.value * SEGMENTS))
const color = computed(() => f.value >= 0.9 ? 'bg-error' : f.value >= 0.75 ? 'bg-warning' : 'bg-success')
</script>

<template>
  <div
    class="flex gap-px"
    role="meter"
    :aria-valuenow="Math.round(f * 100)"
    aria-valuemin="0"
    aria-valuemax="100"
  >
    <span
      v-for="i in SEGMENTS"
      :key="i"
      class="h-2.5 flex-1"
      :class="i <= lit ? color : 'bg-accented'"
    />
  </div>
</template>
