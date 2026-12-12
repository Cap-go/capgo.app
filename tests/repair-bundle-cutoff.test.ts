import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { replaceCycleSql } from '../scripts/repair_bundle_sizes.ts'
import { executeSQL } from './test-utils.ts'

it.each(['2026-03-15T13:45:00.123Z', '2026-03-15T00:00:00.000Z'])('preserves the storage refresh cutoff %s', async (cutoff) => {
  const app = `com.example.repair.${randomUUID()}`
  try {
    await executeSQL(replaceCycleSql, [app, randomUUID(), '2026-03-01', '2026-03-01T00:00:00Z', cutoff, '[]'])
    const rows = await executeSQL('SELECT calculated_until = $2::timestamptz AS preserved FROM public.daily_storage_hourly_refreshes WHERE app_id = $1', [app, cutoff])
    expect(rows).toEqual([{ preserved: true }])
  }
  finally {
    await executeSQL('DELETE FROM public.daily_storage_hourly_refreshes WHERE app_id = $1', [app])
  }
})
