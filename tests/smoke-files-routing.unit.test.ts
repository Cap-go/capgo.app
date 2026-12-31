import type { SmokeDeps } from '../scripts/smoke-files-routing'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { SMOKE_HOSTS, SMOKE_PROBES, smokeFilesRouting } from '../scripts/smoke-files-routing'

const [firstHost, secondHost] = SMOKE_HOSTS
const [healthProbe, bundleProbe] = SMOKE_PROBES

function reply(status: number, source?: string): Response {
  return new Response('x', { status, headers: source ? { 'X-Worker-Source': source } : {} })
}

type Respond = (path: string, host: string, attempt: number) => Response

const healthy: Respond = path => reply(path === healthProbe.path ? 200 : 404, 'capgo_files-prod-32.8.4')
/** The outage: every /files request falls through to a plugin Worker. */
const outage: Respond = () => reply(404, 'capgo_plugin-eu-prod-12.201.4')

/** `respond` gets the path, the host and that pair's 1-based attempt number. */
function setup(respond: Respond) {
  const calls: Record<string, number> = {}
  const deps = {
    fetch: vi.fn<SmokeDeps['fetch']>(async (url) => {
      calls[url] = (calls[url] ?? 0) + 1
      const { host, pathname } = new URL(url)
      return respond(pathname, host, calls[url])
    }),
    sleep: vi.fn<SmokeDeps['sleep']>(async () => {}),
    log: vi.fn<SmokeDeps['log']>(),
    error: vi.fn<SmokeDeps['error']>(),
  }
  const attempts = (host: string) => SMOKE_PROBES.map(({ path }) => calls[`https://${host}${path}`])
  return { attempts, deps }
}

describe('files routing smoke check', () => {
  it.concurrent('passes after two good attempts, probing both paths on both hosts', async () => {
    const { attempts, deps } = setup(healthy)
    expect(await smokeFilesRouting(deps)).toBe(true)
    expect(attempts('plugin.capgo.app')).toEqual([2, 2])
    expect(attempts('updater.capgo.com.cn')).toEqual([2, 2])
    expect(deps.fetch).toHaveBeenCalledTimes(8)
    for (const [, init] of deps.fetch.mock.calls) {
      expect(init.redirect).toBe('manual')
      expect(init.signal).toBeInstanceOf(AbortSignal)
      // Read-only: a plain GET.
      expect(init.method).toBeUndefined()
      expect(init.body).toBeUndefined()
    }
    expect(deps.sleep.mock.calls).toEqual([[5_000], [5_000]])
    expect(deps.log).toHaveBeenCalledTimes(2)
    expect(deps.error).not.toHaveBeenCalled()
  })

  it.concurrent('probes the health route and the bundle read path', () => {
    expect(healthProbe).toEqual({ path: '/files/ok', status: 200 })
    expect(bundleProbe.path).toMatch(/^\/files\/read\/attachments\/orgs\/.+\.zip$/)
    expect(bundleProbe.status).toBe(404)
  })

  it.concurrent('accepts an unversioned worker name', async () => {
    const { deps } = setup(path => reply(path === healthProbe.path ? 200 : 404, 'capgo_files-prod'))
    expect(await smokeFilesRouting(deps)).toBe(true)
  })

  it.concurrent('retries while the snippet propagates, then passes', async () => {
    const { attempts, deps } = setup((path, host, attempt) => {
      if (attempt === 1)
        throw new Error('connection reset')
      return attempt === 2 ? outage(path, host, attempt) : healthy(path, host, attempt)
    })
    expect(await smokeFilesRouting(deps)).toBe(true)
    expect(attempts(firstHost)).toEqual([4, 4])
    expect(attempts(secondHost)).toEqual([4, 4])
    expect(deps.error).not.toHaveBeenCalled()
  })

  it.concurrent('fails when only the first answer is good (old snippet still serving)', async () => {
    const { attempts, deps } = setup((path, host, attempt) => (attempt === 1 ? healthy : outage)(path, host, attempt))
    expect(await smokeFilesRouting(deps)).toBe(false)
    expect(attempts(firstHost)).toEqual([5, 5])
  })

  it.concurrent.each<[string, Respond]>([
    ['every /files request reaches a plugin worker (outage symptom)', outage],
    ['only the health route reaches the files worker', (path, host, attempt) => (path === healthProbe.path ? healthy : outage)(path, host, attempt)],
    ['only the bundle path reaches the files worker', (path, host, attempt) => (path === bundleProbe.path ? healthy : outage)(path, host, attempt)],
    ['another worker answers with the expected statuses', path => reply(path === healthProbe.path ? 200 : 404, 'capgo_plugin-eu-prod-12.201.4')],
    ['a worker name only shares the prefix', path => reply(path === healthProbe.path ? 200 : 404, 'capgo_files-production-1.0.0')],
    ['the worker header is missing', path => reply(path === healthProbe.path ? 200 : 404)],
    ['the health path is lost in the rewrite', () => reply(404, 'capgo_files-prod-32.8.4')],
    ['the files worker errors', () => reply(500, 'capgo_files-prod-32.8.4')],
    ['the host redirects', () => reply(302, 'capgo_files-prod-32.8.4')],
  ])('fails after five attempts when %s', async (_, respond) => {
    const { attempts, deps } = setup(respond)
    expect(await smokeFilesRouting(deps)).toBe(false)
    expect(attempts(firstHost)).toEqual([5, 5])
    expect(attempts(secondHost)).toEqual([5, 5])
    expect(deps.log).not.toHaveBeenCalled()
  })

  it.concurrent.each(SMOKE_HOSTS)('fails overall when only %s fails, and reports its response', async (badHost) => {
    const { deps } = setup((path, host, attempt) => (host === badHost ? outage : healthy)(path, host, attempt))
    expect(await smokeFilesRouting(deps)).toBe(false)
    expect(deps.log).toHaveBeenCalledOnce()
    expect(deps.error).toHaveBeenCalledOnce()
    const message = deps.error.mock.calls[0][0]
    expect(message).toContain(badHost)
    expect(message).toContain('attempt 5')
    expect(message).toContain(`${healthProbe.path}: status 404, expected 200`)
    expect(message).toContain('x-worker-source: capgo_plugin-eu-prod-12.201.4')
  })

  it.concurrent('reports the error when a host never responds', async () => {
    const { deps } = setup(() => {
      throw new Error('connection reset')
    })
    expect(await smokeFilesRouting(deps)).toBe(false)
    expect(deps.error.mock.calls[0][0]).toContain('no response, Error: connection reset')
  })

  it.concurrent('runs only after a successful snippet deployment, without secrets', () => {
    const { jobs } = parse(readFileSync('.github/workflows/build_and_deploy.yml', 'utf8'))
    const job = jobs.smoke_files_routing
    expect(job.needs).toEqual(['changes', 'deploy_snippets'])
    // A status function is required: optional deploy jobs upstream are often skipped.
    expect(job.if).toContain('!cancelled()')
    expect(job.if).toContain('needs.deploy_snippets.result == \'success\'')
    expect(job.permissions).toEqual({ contents: 'read' })
    expect(job.steps.at(-1).run).toBe('bun scripts/smoke-files-routing.ts')
    expect(JSON.stringify(job)).not.toContain('secrets.')
  })
})
