// Flight Deck theme: tokens live in assets/css/main.css; these are the component-level overrides.
// Spelled out instead of `label-caps` where Nuxt UI sets its own size/weight: tailwind-merge can only
// drop the defaults it recognises.
const caps = 'font-condensed text-[11px] font-medium uppercase tracking-[0.06em]'

export default defineAppConfig({
  ui: {
    colors: { primary: 'signal', neutral: 'stone', success: 'green', warning: 'amber', error: 'red', info: 'cyan' },
    table: {
      slots: {
        root: 'shrink-0 border border-default rounded-sm',
        base: 'border-separate border-spacing-0',
        thead: 'bg-muted',
        th: `${caps} text-muted py-1.5 px-3 border-b border-default`,
        td: 'py-1.5 px-3 text-[13px] border-b border-default/60',
        tbody: 'divide-y-0 [&>tr:last-child>td]:border-b-0',
        empty: 'py-6 text-muted'
      }
    },
    card: { slots: { root: 'shadow-none rounded-sm', header: 'py-2.5 sm:px-4', body: 'sm:p-4' } },
    modal: { slots: { content: 'shadow-none ring-1 ring-accented rounded-sm', title: `${caps} text-[12px] text-highlighted`, description: 'text-xs' } },
    tabs: { slots: { label: `${caps} text-[12px]` } },
    formField: { slots: { label: `${caps} text-muted`, help: 'text-xs text-dimmed', description: 'text-xs text-dimmed', hint: 'text-xs text-dimmed' } },
    badge: { slots: { base: 'rounded-sm font-mono' } },
    dashboardNavbar: { slots: { root: 'h-12 sm:px-4', title: `${caps} text-[13px] text-highlighted` } },
    // min-h-0: the system bar sits above the dashboard, so panels fill the rest, not the viewport.
    dashboardPanel: { slots: { root: 'min-h-0', body: 'sm:p-4 gap-3 sm:gap-4' } },
    dashboardSidebar: { slots: { root: 'min-h-0' } },
    alert: { slots: { root: 'rounded-sm', title: `${caps} text-[12px]` } }
  }
})
