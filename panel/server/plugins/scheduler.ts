/** Loads schedules after bootstrap (plugins run in file order: bootstrap, scheduler, sftp). */
export default defineNitroPlugin(async (nitro) => {
  const n = await startScheduler()
  if (n) console.info(`[chronos] Scheduler: ${n} schedule(s) loaded`)
  nitro.hooks.hook('close', stopScheduler)
})
