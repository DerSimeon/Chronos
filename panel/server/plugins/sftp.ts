import { startSftp } from '../sftp/server'

/** SFTP is opt-in: CHRONOS_SFTP_BIND=host:port (e.g. 127.0.0.1:2022 or 0.0.0.0:2022). */
export default defineNitroPlugin(async (nitro) => {
  const bind = process.env.CHRONOS_SFTP_BIND?.trim()
  if (!bind) return
  const m = /^(.+):(\d{1,5})$/.exec(bind)
  if (!m) throw new Error(`[chronos] CHRONOS_SFTP_BIND must be host:port, got "${bind}"`)
  const stop = await startSftp(m[1]!.replace(/^\[|\]$/g, ''), Number(m[2]))
  console.info(`[chronos] SFTP listening on ${bind}`)
  nitro.hooks.hook('close', stop)
})
