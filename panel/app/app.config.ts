// Flight Deck theme: tokens live in assets/css/main.css; these are the component-level overrides.
export default defineAppConfig({
  ui: {
    colors: { primary: 'signal', neutral: 'stone', success: 'green', warning: 'amber', error: 'red', info: 'cyan' },
    table: {
      slots: {
        th: 'label-caps text-muted py-2',
        td: 'py-2'
      }
    },
    card: { slots: { root: 'shadow-none' } },
    modal: { slots: { content: 'shadow-none ring-1 ring-accented' } },
    tabs: { slots: { label: 'label-caps text-[12px]' } }
  }
})
