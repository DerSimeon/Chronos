// Component-level overrides for the Option D theme; tokens live in assets/css/main.css.
export default defineAppConfig({
  ui: {
    colors: { primary: 'sky', neutral: 'slate', success: 'green', warning: 'amber', error: 'red', info: 'sky' },
    button: { slots: { base: 'rounded-lg font-medium' } },
    input: { slots: { base: 'rounded-md' } },
    table: {
      slots: {
        root: 'shrink-0 border border-default rounded-[10px]',
        base: 'w-full border-separate border-spacing-0',
        thead: '',
        th: 'text-xs font-medium text-muted py-2.5 px-3.5 text-left border-b border-default',
        td: 'py-2.5 px-3.5 text-[13px] border-b border-muted',
        tbody: 'divide-y-0 [&>tr:last-child>td]:border-b-0',
        empty: 'py-6 text-muted'
      }
    },
    card: { slots: { root: 'shadow-none rounded-xl bg-[#11161D]', header: 'py-3 sm:px-4', body: 'sm:p-4' } },
    modal: { slots: { content: 'shadow-xl ring-1 ring-accented rounded-xl bg-[#11161D]', title: 'text-base font-semibold text-highlighted', description: 'text-[13px]' } },
    tabs: {
      slots: { label: 'text-[14px] font-medium', trigger: 'pb-3' },
      variants: { variant: { link: { list: 'border-default', indicator: 'bg-primary h-0.5' } } }
    },
    formField: { slots: { label: 'text-xs font-normal text-muted', help: 'text-xs text-dimmed', description: 'text-xs text-dimmed', hint: 'text-xs text-dimmed' } },
    badge: { slots: { base: 'rounded-full font-mono' } },
    dashboardNavbar: { slots: { root: 'h-auto min-h-14 border-b-0 pt-6 px-4 sm:px-7', title: 'text-[22px] font-semibold text-highlighted' } },
    dashboardPanel: { slots: { root: 'min-h-0', body: 'p-4 sm:px-7 sm:py-5 gap-4 sm:gap-5' } },
    alert: { slots: { root: 'rounded-[10px]', title: 'text-[13px] font-semibold' } }
  }
})
