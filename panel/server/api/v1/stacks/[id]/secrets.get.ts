/** Secret sharing overview: names only, never values. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:read')
  // Database login URLs (CHRONOS_DB_<NAME>_URL) name the logins: only for callers who may see databases.
  const dbNames = (await requirePrincipal(event)).scopes.has('database:read')
  const db = usePrisma()
  const [shares, incoming, files, env] = await Promise.all([
    db.secretShare.findMany({ where: { ownerStackId: stack.id }, include: { target: { select: { id: true, slug: true, name: true } } } }),
    db.secretShare.findMany({ where: { targetStackId: stack.id }, include: { owner: { select: { slug: true, name: true } } }, orderBy: [{ owner: { slug: 'asc' } }, { key: 'asc' }] }),
    db.secretFile.findMany({ where: { stackId: stack.id }, orderBy: { path: 'asc' } }),
    db.secretEnv.findMany({ where: { stackId: stack.id }, orderBy: { name: 'asc' } })
  ])
  const template = stack.templateSlug ? await getTemplate(stack.templateSlug) : null
  return {
    slug: stack.slug,
    /** Template stacks: keys of the custom secrets (null = not a template stack). */
    custom: template ? customSecrets(template, stack.vars).map(v => v.key) : null,
    configured: useNode(stack.nodeId).secrets.configured(),
    own: stack.vars.filter(v => v.secret && (dbNames || !isDbVar(v))).map(v => ({ key: v.key, sharedWith: shares.filter(s => s.key === v.key).map(s => s.target) })),
    shared: incoming.map(s => ({ slug: s.owner.slug, name: s.owner.name, key: s.key })),
    files: files.map(f => ({ path: f.path, writable: f.writable })),
    env: env.map(e => ({ name: e.name, ref: e.ref }))
  }
})
