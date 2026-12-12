import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { Worker } from '../scripts/lib/cloudflare-config.ts'
import { readWorkerConfig } from '../scripts/lib/cloudflare-config.ts'

const resourceConfig = z.object({
  hyperdrive: z.array(z.object({ binding: z.string(), id: z.string() })),
  analytics_engine_datasets: z.array(z.object({ binding: z.string(), dataset: z.string() })),
  r2_buckets: z.array(z.object({ binding: z.string(), bucket_name: z.string() })),
})

async function config(worker: Worker, mode: string) {
  return resourceConfig.parse(await readWorkerConfig(worker, mode))
}

describe('preprod resource isolation', () => {
  it.each(['api', 'files', 'plugin'] as const)('keeps %s database connections and telemetry separate from production', async (worker) => {
    const preprod = await config(worker, 'preprod')
    const prod = await config(worker, worker === 'plugin' ? 'prod_eu' : 'prod')
    const productionDatabases = new Set(prod.hyperdrive.map(binding => binding.id))
    const productionDatasets = new Set(prod.analytics_engine_datasets.map(binding => binding.dataset))

    expect(preprod.hyperdrive.length).toBeGreaterThan(0)
    for (const binding of preprod.hyperdrive)
      expect(productionDatabases.has(binding.id), binding.binding).toBe(false)
    for (const binding of preprod.analytics_engine_datasets)
      expect(productionDatasets.has(binding.dataset), binding.binding).toBe(false)
  })

  it('keeps uploaded dev bundles out of the production bucket', async () => {
    const preprod = (await config('files', 'preprod')).r2_buckets
    const productionBuckets = new Set((await config('files', 'prod')).r2_buckets.map(binding => binding.bucket_name))

    expect(preprod.length).toBeGreaterThan(0)
    for (const binding of preprod)
      expect(productionBuckets.has(binding.bucket_name), binding.binding).toBe(false)
  })
})
