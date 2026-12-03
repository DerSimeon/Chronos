<script setup lang="ts">
/** Small line chart (0..max) with a soft area under it; `label` is read out instead of the shape. */
const props = withDefaults(defineProps<{ values: number[], max?: number, color?: string, label: string, area?: boolean }>(), { max: 100, color: '#7CC4FA', area: true })

const W = 120
const H = 32
const points = computed(() => {
  const v = props.values.length > 1 ? props.values : [props.values[0] ?? 0, props.values[0] ?? 0]
  const step = W / (v.length - 1)
  return v.map((x, i) => `${(i * step).toFixed(1)},${(H - 2 - Math.min(1, Math.max(0, x / (props.max || 1))) * (H - 4)).toFixed(1)}`)
})
const line = computed(() => points.value.join(' '))
const fill = computed(() => `0,${H} ${line.value} ${W},${H}`)
</script>

<template>
  <svg
    :viewBox="`0 0 ${W} ${H}`"
    preserveAspectRatio="none"
    role="img"
    :aria-label="label"
    class="block h-10 w-full"
  >
    <polygon
      v-if="area"
      :points="fill"
      :fill="color"
      fill-opacity="0.12"
    />
    <polyline
      :points="line"
      fill="none"
      :stroke="color"
      stroke-width="1.5"
      vector-effect="non-scaling-stroke"
    />
  </svg>
</template>
