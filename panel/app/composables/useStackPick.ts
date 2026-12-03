/** Stack picker for the global Schedules/Backups pages: ?stack= in the URL, defaults to the first stack. */
export function useStackPick() {
  const { rows } = useFleet()
  const route = useRoute()
  const router = useRouter()
  const items = computed(() => rows.value.map(r => ({ label: r.stack.name, value: r.stack.id })))
  const stackId = computed({
    get: () => (rows.value.some(r => r.stack.id === route.query.stack) ? route.query.stack as string : rows.value[0]?.stack.id),
    set: v => void router.replace({ query: { ...route.query, stack: v } })
  })
  const row = computed(() => rows.value.find(r => r.stack.id === stackId.value))
  return { items, stackId, row }
}
