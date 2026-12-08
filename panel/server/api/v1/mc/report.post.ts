/** Velocity plugin heartbeat: the last report is kept in memory. Audited only when the proxy (re)connects. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'mc:report')
  const report = await readValidatedBody(event, mcReportSchema.parse)
  if (storeMcReport(report)) await audit(event, { action: 'mc.report', resourceType: 'mc', detail: { servers: report.servers.length } })
  setResponseStatus(event, 204)
  return null
})
