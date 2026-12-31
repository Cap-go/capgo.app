import type { SmokeDeps } from '../scripts/smoke-files-routing'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { SMOKE_HOSTS, SMOKE_PATH, smokeFilesRouting } from '../scripts/smoke-files-routing'

const [firstHost, secondHost] = SMOKE_HOSTS

function reply(status: number, source?: string): Response {
  return new Response('x', { status, headers: source ? { 'X-Worker-Source': source } : {} })
}

const filesReply = () => reply(206, 'capgo_files-prod-32.8.3')

/** `respond` gets the host and its 1-based attempt number. */
function setup(respond: (host: string, attempt: number) => Response) {
  const attempts: Record<string, number> = {}
  const deps = {
    fetch: vi.fn<SmokeDeps['fetch']>(async (url) => {
      const { host } = new URL(url)
      attempts[host] = (attempts[host] ?? 0) + 1
      return respond(host, attempts[host])
    }),
    sleep: vi.fn<SmokeDeps['sleep']>(async () => {}),
    log: vi.fn<SmokeDeps['log']>(),
    error: vi.fn<SmokeDeps['error']>(),
  }
  return { attempts, deps }
}

describe('files routing smoke check', () => {
  it.concurrent('passes on the first try with a ranged GET per host', async () => {
    const { deps } = setup(filesReply)
    expect(await smokeFilesRouting(deps)).toBe(true)
    expect(deps.fetch.mock.calls.map(([url]) => url)).toEqual([
      `https://plugin.capgo.app${SMOKE_PATH}`,
      `https://updater.capgo.com.cn${SMOKE_PATH}`,
    ])
    for (const [, init] of deps.fetch.mock.calls) {
      expect(init.headers).toEqual({ Range: 'bytes=0-1023' })
      expect(init.signal).toBeInstanceOf(AbortSignal)
    }
    expect(deps.sleep).not.toHaveBeenCalled()
    expect(deps.log).toHaveBeenCalledTimes(2)
    expect(deps.error).not.toHaveBeenCalled()
  })

  it.concurrent('accepts a 200 and an unversioned worker name', async () => {
    const { deps } = setup(() => reply(200, 'capgo_files-prod'))
    expect(await smokeFilesRouting(deps)).toBe(true)
  })

  it.concurrent('retries while the snippet propagates, then passes', async () => {
    const { attempts, deps } = setup((_, attempt) => {
      if (attempt === 1)
        throw new Error('connection reset')
      return attempt === 2 ? reply(404, 'capgo_plugin-eu-prod-32.8.3') : filesReply()
    })
    expect(await smokeFilesRouting(deps)).toBe(true)
    expect(attempts).toEqual({ [firstHost]: 3, [secondHost]: 3 })
    expect(deps.sleep.mock.calls).toEqual([[5_000], [5_000], [5_000], [5_000]])
    expect(deps.error).not.toHaveBeenCalled()
  })

  it.concurrent.each([
    ['another worker answers', () => reply(206, 'capgo_plugin-eu-prod-32.8.3')],
    ['a worker name only shares the prefix', () => reply(206, 'capgo_files-production-32.8.3')],
    ['the worker header is missing', () => reply(206)],
    ['the route is missing (outage symptom)', () => reply(404, 'capgo_plugin-eu-prod-32.8.3')],
    ['the files worker itself answers 404', () => reply(404, 'capgo_files-prod-32.8.3')],
  ])('fails after five attempts when %s', async (_, respond) => {
    const { attempts, deps } = setup(respond)
    expect(await smokeFilesRouting(deps)).toBe(false)
    expect(attempts).toEqual({ [firstHost]: 5, [secondHost]: 5 })
    expect(deps.log).not.toHaveBeenCalled()
  })

  it.concurrent.each(SMOKE_HOSTS)('fails overall when only %s fails, and reports its response', async (badHost) => {
    const { attempts, deps } = setup(host => host === badHost ? reply(404, 'capgo_plugin-eu-prod-32.8.3') : filesReply())
    expect(await smokeFilesRouting(deps)).toBe(false)
    expect(attempts).toEqual({ [firstHost]: 1, [secondHost]: 1, [badHost]: 5 })
    expect(deps.log).toHaveBeenCalledOnce()
    expect(deps.error).toHaveBeenCalledOnce()
    const message = deps.error.mock.calls[0][0]
    expect(message).toContain(badHost)
    expect(message).toContain('after 5 attempts')
    expect(message).toContain('status 404')
    expect(message).toContain('x-worker-source: capgo_plugin-eu-prod-32.8.3')
  })

  it.concurrent('reports the error when a host never responds', async () => {
    const { deps } = setup(() => {
      throw new Error('connection reset')
    })
    expect(await smokeFilesRouting(deps)).toBe(false)
    expect(deps.error.mock.calls[0][0]).toContain('no response: Error: connection reset')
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
