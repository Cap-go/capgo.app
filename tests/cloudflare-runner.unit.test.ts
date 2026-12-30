import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { absoluteFileOptions, main } from '../scripts/cloudflare.ts'
import { localCompatibilityDate, readRelocatableConfig, readWorkerConfigs, workerModes, WORKERS } from '../scripts/lib/cloudflare-config.ts'

const scripts: Record<string, string> = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts

describe('scripts/cloudflare.ts', () => {
  it('keeps file options relative to the caller, not to the Worker folder', () => {
    expect(absoluteFileOptions(['--secrets-file=a/.env', '--env-file', '../b/.env', '--port=8787', '--dry-run'], '/repo/sub'))
      .toEqual(['--secrets-file=/repo/sub/a/.env', '--env-file', '/repo/b/.env', '--port=8787', '--dry-run'])
    expect(absoluteFileOptions(['--env-file=/abs/.env'], '/repo')).toEqual(['--env-file=/abs/.env'])
  })

  it('refuses unknown commands, Workers and modes before running anything', async () => {
    await expect(main([])).rejects.toThrow('Usage')
    await expect(main(['toString', 'api', 'prod'])).rejects.toThrow('Usage')
    await expect(main(['deploy', 'snippet', 'prod'])).rejects.toThrow('Usage')
    await expect(main(['deploy', 'api'])).rejects.toThrow('Unknown api mode (none)')
    await expect(main(['deploy', 'api', 'production'])).rejects.toThrow('Unknown api mode production. Available: ')
  })

  it('is called with a Worker and a mode that exist in every package script', async () => {
    const calls = Object.entries(scripts).flatMap(([name, script]) => [...script.matchAll(/scripts\/cloudflare\.ts (\S+) (\S+) (\S+)/g)].map(match => ({ name, command: match[1], worker: match[2], mode: match[3] })))
    expect(calls.length).toBeGreaterThan(10)
    for (const { name, command, worker, mode } of calls) {
      expect(['build', 'deploy', 'dev'], name).toContain(command)
      const known = WORKERS.find(candidate => candidate === worker)
      expect(known, name).toBeDefined()
      expect(await workerModes(known!), name).toContain(mode)
    }
  })

  it('uploads secrets only to Workers that a mode deploys', async () => {
    const names = (await Promise.all(WORKERS.map(async worker => Object.values(await readWorkerConfigs(worker))))).flat().map(config => config.name)
    const uploads = Object.values(scripts).flatMap(script => [...script.matchAll(/wrangler secret bulk \S+ --name (\S+)/g)].map(match => match[1]))
    expect(uploads.length).toBeGreaterThanOrEqual(8)
    expect(uploads.filter(name => !names.includes(name))).toEqual([])
  })
})

describe('Worker configs', () => {
  it.each(WORKERS)('requires a known %s mode, so a bare deploy cannot pick an environment', async (worker) => {
    await expect(readRelocatableConfig(worker, '')).rejects.toThrow('Unknown mode')
    await expect(readRelocatableConfig(worker, 'nope')).rejects.toThrow('Unknown mode')
  })

  it('clamps the local compatibility date to what workerd supports', () => {
    const today = new Date().toISOString().slice(0, 10)
    expect(localCompatibilityDate({ WRANGLER_DEV_MAX_COMPATIBILITY_DATE: '2026-09-30' })).toBe('2026-09-30')
    expect(localCompatibilityDate({ WRANGLER_DEV_MAX_COMPATIBILITY_DATE: '2999-01-01' })).toBe(today)
    expect(localCompatibilityDate({ WRANGLER_DEV_COMPATIBILITY_DATE: '2026-08-01' })).toBe('2026-08-01')
  })
})
