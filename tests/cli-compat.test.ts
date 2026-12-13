import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { MIN_CLI_VERSION, MIN_CLI_VERSION_REASON } from '../supabase/functions/_backend/utils/cliMinVersion.ts'
import { APIKEY_TEST_ALL, CLOUDFLARE_API_URL, CLOUDFLARE_FILES_URL, getEndpointUrl } from './test-utils'

const execFileAsync = promisify(execFile)

// Hosted PostgREST is closed to API clients. In production the sb.capgo.app snippet
// sends a supabase-js CLI's PostgREST calls to /private/legacy_cli/rest/v1 and the
// rest of the host to Supabase; this proxy does the same for the local stack.
async function startSbCapgoProxy(supabaseUrl: string) {
  const restPaths: string[] = []
  const legacyRestBase = new URL(getEndpointUrl('/private/legacy_cli'))
  const supabaseBase = new URL(supabaseUrl)
  const server = createServer(async (req, res) => {
    // Only a path and query from the local CLI; the origin is always one of ours.
    const { pathname, search } = new URL(req.url ?? '/', 'http://127.0.0.1')
    const isRest = pathname.startsWith('/rest/v1/')
    if (isRest)
      restPaths.push(pathname)
    const target = new URL(isRest ? `${legacyRestBase.pathname}${pathname}` : pathname, isRest ? legacyRestBase : supabaseBase)
    target.search = search
    const chunks: Buffer[] = []
    for await (const chunk of req)
      chunks.push(chunk as Buffer)
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers)) {
      if (name !== 'host' && name !== 'connection' && typeof value === 'string')
        headers.set(name, value)
    }
    const response = await fetch(target, {
      method: req.method,
      headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    })
    const responseHeaders = Object.fromEntries([...response.headers].filter(([name]) => name !== 'content-encoding' && name !== 'content-length'))
    res.writeHead(response.status, responseHeaders)
    res.end(Buffer.from(await response.arrayBuffer()))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    restPaths,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

describe('CLI min-version compatibility', () => {
  it('publishes the pinned min CLI version and reason on /private/config', async () => {
    const response = await fetch(getEndpointUrl('/private/config'))
    expect(response.status).toBe(200)
    const body = await response.json() as {
      minCliVersion?: string
      minCliVersionReason?: string
    }
    expect(body.minCliVersion).toBe(MIN_CLI_VERSION)
    expect(body.minCliVersionReason).toBe(MIN_CLI_VERSION_REASON)
  })

  it('runs the pinned min CLI against the current API', async () => {
    const { stdout: versionOut } = await execFileAsync('bunx', [`@capgo/cli@${MIN_CLI_VERSION}`, '--version'], {
      timeout: 120000,
    })
    expect(versionOut.trim()).toBe(MIN_CLI_VERSION)

    const proxy = await startSbCapgoProxy((env.SUPABASE_URL || 'http://127.0.0.1:54321').replace(/\/$/, ''))
    // The pinned CLI sends API calls to `<supa host>/functions/v1`. Only `triggers` is left
    // there, so configure it the way a self-host does: localApi / localApiFiles name the
    // Cloudflare Workers, localSupa the Supabase host for its PostgREST calls.
    const cwd = await mkdtemp(join(tmpdir(), 'capgo-cli-compat-'))
    try {
      await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'cli-compat', version: '1.0.0' }))
      await writeFile(join(cwd, 'capacitor.config.json'), JSON.stringify({
        appId: 'com.capgo.clicompat',
        appName: 'CLI compat',
        webDir: 'dist',
        plugins: {
          CapacitorUpdater: {
            localApi: CLOUDFLARE_API_URL,
            localApiFiles: CLOUDFLARE_FILES_URL,
            localSupa: proxy.url,
            localSupaAnon: env.SUPABASE_ANON_KEY || '',
          },
        },
      }))
      await execFileAsync('bunx', [
        `@capgo/cli@${MIN_CLI_VERSION}`,
        'app',
        'list',
        '--output-text',
        '-a',
        APIKEY_TEST_ALL,
      ], {
        cwd,
        timeout: 120000,
      })
    }
    finally {
      await proxy.close()
      await rm(cwd, { recursive: true, force: true })
    }
    // The CLI resolved its user through PostgREST, answered by the API route.
    expect(proxy.restPaths.length).toBeGreaterThan(0)
  }, 300000)
})
