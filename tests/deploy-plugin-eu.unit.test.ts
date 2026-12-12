import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { deployPluginEu } from '../scripts/deploy-plugin-eu.ts'

function steps(upload: (output: string) => void) {
  const configs: unknown[] = []
  const run = {
    build: vi.fn(),
    upload: vi.fn(upload),
    promote: vi.fn((_version: string, config: string) => {
      configs.push(JSON.parse(readFileSync(config, 'utf8')))
    }),
  }
  return { run, configs }
}

describe('production plugin deployment', () => {
  it('deploys each newly uploaded Version ID at 100% across retries', async () => {
    const ids = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222']
    const { run, configs } = steps((output) => {
      writeFileSync(output, `${JSON.stringify({ type: 'wrangler-session' })}\n${JSON.stringify({ type: 'version-upload', worker_name: 'capgo_plugin-eu-prod', version_id: ids.shift() })}\n`)
    })
    await deployPluginEu(run)
    await deployPluginEu(run)
    expect(run.build).toHaveBeenCalledTimes(2)
    expect(run.promote.mock.calls.map(([version]) => version)).toEqual([
      '11111111-1111-1111-1111-111111111111',
      '22222222-2222-2222-2222-222222222222',
    ])
    // Routes stay out: the custom-domain API manages some of them.
    expect(configs[0]).toEqual(expect.objectContaining({ name: 'capgo_plugin-eu-prod', logpush: true, observability: expect.objectContaining({ enabled: true }) }))
    expect(configs[0]).not.toHaveProperty('routes')
    expect(run.upload.mock.calls.every(([output]) => !existsSync(output))).toBe(true)
  })

  it('does not deploy after an upload failure', async () => {
    const { run } = steps(() => {
      throw new Error('upload failed')
    })
    await expect(deployPluginEu(run)).rejects.toThrow('upload failed')
    expect(run.promote).not.toHaveBeenCalled()
  })

  it('does not fall back to an older version when the upload returns no ID', async () => {
    const { run } = steps((output) => {
      writeFileSync(output, JSON.stringify({ type: 'version-upload', worker_name: 'capgo_plugin-eu-prod', version_id: null }))
    })
    await expect(deployPluginEu(run)).rejects.toThrow('refusing to deploy another version')
    expect(run.promote).not.toHaveBeenCalled()
  })
})
