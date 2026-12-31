import type { BuildChartWindow } from '~/services/buildCharts'
import type { ConsoleClient } from '~/services/consoleClient'
import { dayIndexInWindow, fetchAllRows } from '~/services/buildCharts'
import { getCapgoApiErrorName } from '~/services/capgoApi'

interface BuildScope { orgId: string, appId: string }

export async function fetchBuildTimeSeconds(capgo: ConsoleClient, window: BuildChartWindow, { orgId, appId }: BuildScope) {
  const { data, error, status } = await capgo.rpc('get_build_time_daily_seconds', {
    ...(orgId ? { p_org_id: orgId } : { p_app_id: appId }),
    p_start: window.startISO,
    p_end: window.endISO,
  })

  const seconds = Array.from({ length: window.dayCount }).fill(0) as number[]
  if (!error) {
    for (const row of data ?? [])
      seconds[row.day_index] = row.billable_seconds
    return seconds
  }

  // The console can deploy before the API allowlist. Only an old API's explicit
  // rejection of this RPC warrants paging through the original gated table read.
  if (status !== 403 || await getCapgoApiErrorName(error) !== 'unsupported_query')
    throw error

  const rows = await fetchAllRows<{ created_at: string, billable_seconds: number }>((from, to) => capgo
    .from('build_logs')
    .select('created_at, billable_seconds')
    .eq(orgId ? 'org_id' : 'app_id', orgId || appId)
    .gte('created_at', window.startISO)
    .lte('created_at', window.endISO)
    .order('created_at')
    .range(from, to))

  for (const row of rows) {
    const index = dayIndexInWindow(new Date(row.created_at), window.windowStart)
    if (index >= 0 && index < window.dayCount)
      seconds[index] += row.billable_seconds
  }
  return seconds
}
