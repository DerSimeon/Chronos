<script setup lang="ts">
/** A page section: rounded card with a title row and optional actions. Use instead of UCard. */
defineProps<{ title: string }>()
</script>

<template>
  <section class="card overflow-hidden">
    <header class="flex min-h-12 items-center gap-2 px-4 pt-3.5 pb-1">
      <h2 class="text-[15px] font-semibold text-highlighted">
        {{ title }}
      </h2>
      <div class="ms-auto flex items-center gap-2">
        <slot name="actions" />
      </div>
    </header>
    <div class="px-4 pt-2 pb-4">
      <slot />
    </div>
  </section>
</template>
