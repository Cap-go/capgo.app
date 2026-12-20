import { describe, expect, it } from 'vitest'
import { compatibilityDateViolations, todayUtcIsoDate } from '../scripts/check-wrangler-compat-date.ts'
import { readWorkerConfigs, WORKERS } from '../scripts/lib/cloudflare-config.ts'

describe('check-wrangler-compat-date', () => {
  it('reports the modes whose date is after the maximum or missing', () => {
    expect(compatibilityDateViolations('api', {
      past: { compatibility_date: '2026-04-21' },
      same: { compatibility_date: '2026-11-10' },
      future: { compatibility_date: '2026-11-17' },
      none: {},
    }, '2026-11-10')).toEqual([
      { worker: 'api', mode: 'future', date: '2026-11-17' },
      { worker: 'api', mode: 'none', date: undefined },
    ])
  })

  it('uses the UTC day', () => {
    expect(todayUtcIsoDate(new Date('2026-11-10T23:59:59Z'))).toBe('2026-11-10')
  })

  it('finds one shared, deployable date in every Worker', async () => {
    const dates = new Set<string | undefined>()
    for (const worker of WORKERS) {
      const modes = await readWorkerConfigs(worker)
      expect(compatibilityDateViolations(worker, modes, todayUtcIsoDate())).toEqual([])
      Object.values(modes).forEach(config => dates.add(config.compatibility_date))
    }
    // GoTrue keeps its own copy of the date: only its folder may trigger its deploy.
    expect(dates.size).toBe(1)
  })
})
