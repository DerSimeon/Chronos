<script setup lang="ts">
/** Bordered instrument panel with a caps title bar; replaces UCard for page sections. */
defineProps<{ title: string }>()
</script>

<template>
  <section class="rounded-sm border border-default">
    <header class="flex h-8 items-center gap-2 border-b border-default bg-muted px-3">
      <h2 class="label-caps text-muted">
        {{ title }}
      </h2>
      <div class="ms-auto flex items-center gap-2">
        <slot name="actions" />
      </div>
    </header>
    <div class="p-3 sm:p-4">
      <slot />
    </div>
  </section>
</template>
