/** Staged-deploy helpers. Refuses staged operations on a stack with staging off. */
export function assertStaging(stack: { staging: boolean }): void {
  if (!stack.staging) throw createError({ statusCode: 409, statusMessage: 'Staging is off for this stack', data: { code: 'staging_disabled' } })
}
