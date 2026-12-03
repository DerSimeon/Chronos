/** Up/Down a stack from a list row; refreshes the fleet a moment later so the lamp follows. */
export function useStackPower(onChanged: () => unknown) {
  const toast = useToast()
  const { t } = useI18n()
  const busy = ref<string | null>(null)
  async function power(stack: Stack, action: 'up' | 'down') {
    busy.value = stack.id
    const label = t(action === 'up' ? 'stacks.start' : 'stacks.stop')
    try {
      await $fetch(`/api/v1/stacks/${stack.id}/${action}`, { method: 'POST' })
      toast.add({ title: t('stacks.started', { action: label, name: stack.name }), color: 'info' })
      setTimeout(() => void onChanged(), 3000)
    } catch (e) {
      toast.add({ title: t('stacks.failed', { action: label }), description: errorMessage(e), color: 'error' })
    } finally {
      busy.value = null
    }
  }
  return { busy, power }
}
