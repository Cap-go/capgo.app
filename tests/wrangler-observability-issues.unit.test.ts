import { describe, expect, it } from 'vitest'
import { readWorkerConfigs } from '../scripts/lib/cloudflare-config.ts'

describe('Workers observability', () => {
  it.each(['api', 'files', 'mcp', 'plugin', 'translation'] as const)('enables Workers Issues on every deployed %s mode', async (worker) => {
    // `local*` modes only run under `dev` and `selfhost` only on self-hosted workerd
    // (selfhost/capgo-workers); every other mode is deployed to Cloudflare.
    const deployed = Object.entries(await readWorkerConfigs(worker)).filter(([mode]) => !mode.startsWith('local') && mode !== 'selfhost')
    expect(deployed.length).toBeGreaterThan(0)

    for (const [mode, config] of deployed) {
      // Issues groups uncaught exceptions, 5xx and console.error output so
      // production failures surface without tailing each worker by hand.
      expect(config.observability, `${worker}:${mode}`).toMatchObject({
        enabled: true,
        issues: { enabled: true },
      })
    }
  })
})
