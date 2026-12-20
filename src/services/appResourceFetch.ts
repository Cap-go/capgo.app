import type { BundleSummaryRow } from '~/services/bundleColumns'
import type { useConsole } from '~/services/console'
import type { Database } from '~/types/database.types'
import { BUNDLE_SUMMARY_COLUMNS } from '~/services/bundleColumns'

type ConsoleClient = ReturnType<typeof useConsole>

export function parsePositiveIntParam(raw: unknown): number {
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0
}

export async function fetchAppById(
  capgo: ConsoleClient,
  appId: string,
): Promise<Database['public']['Tables']['apps']['Row'] | undefined> {
  if (!appId)
    return undefined
  try {
    const { data, error } = await capgo
      .from('apps')
      .select()
      .eq('app_id', appId)
      .single()
    if (error || !data) {
      console.error('no app', error)
      return undefined
    }
    return data
  }
  catch (error) {
    console.error(error)
    return undefined
  }
}

export async function fetchBundleSummaryById(
  capgo: ConsoleClient,
  appId: string,
  bundleId: number,
): Promise<BundleSummaryRow | undefined> {
  if (!appId || bundleId <= 0)
    return undefined
  try {
    const { data, error } = await capgo
      .from('app_versions')
      .select(BUNDLE_SUMMARY_COLUMNS)
      .eq('app_id', appId)
      .eq('id', bundleId)
      .single()
    if (error || !data) {
      console.error('no version', error)
      return undefined
    }
    return data
  }
  catch (error) {
    console.error(error)
    return undefined
  }
}
