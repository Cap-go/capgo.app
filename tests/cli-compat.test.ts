import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { MIN_CLI_VERSION, MIN_CLI_VERSION_REASON } from '../supabase/functions/_backend/utils/cliMinVersion.ts'
import { APIKEY_TEST_ALL, CLOUDFLARE_API_URL, CLOUDFLARE_FILES_URL, getEndpointUrl } from './test-utils'

const execFileAsync = promisify(execFile)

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

    // The pinned CLI sends API calls to `<--supa-host>/functions/v1` when given
    // --supa-host. There are no Supabase Edge Functions any more, so configure it
    // the way a self-host now does: localApi / localApiFiles name the Cloudflare
    // Workers, localSupa / localSupaAnon the Supabase project for its direct SQL.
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
            localSupa: env.SUPABASE_URL || 'http://127.0.0.1:54321',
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
      await rm(cwd, { recursive: true, force: true })
    }
  }, 300000)
})
