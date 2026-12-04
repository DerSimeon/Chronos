<script setup lang="ts">
definePageMeta({ layout: false })
const { t } = useI18n()
const { user } = useUserSession()
</script>

<template>
  <main class="grid min-h-dvh place-items-center p-4">
    <div class="w-full max-w-sm rounded-sm border border-default bg-muted">
      <div class="flex items-center gap-2 border-b border-default px-4 py-3">
        <span class="size-1.5 bg-primary" />
        <span class="font-condensed text-[15px] font-semibold tracking-[0.18em] text-highlighted">CHRONOS</span>
        <span class="ms-auto label-caps text-dimmed">{{ t('welcome.step') }}</span>
      </div>
      <div class="space-y-4 px-4 py-4">
        <div>
          <h1 class="text-base font-semibold text-highlighted">
            {{ t('welcome.title') }}
          </h1>
          <p class="mt-1 text-sm text-muted">
            {{ t('welcome.intro', { username: user?.username }) }}
          </p>
        </div>
        <ProfileForm
          :display-name="user?.displayName ?? user?.username ?? ''"
          :locale="null"
          :submit-label="t('welcome.continue')"
          @saved="navigateTo(safeNext($route.query.next))"
        />
      </div>
    </div>
  </main>
</template>
