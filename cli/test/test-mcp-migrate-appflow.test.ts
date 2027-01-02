import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import AdmZip from 'adm-zip'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterEach, describe, expect, it } from 'bun:test'

const bundlePath = resolve(import.meta.dir, '..', 'dist', 'index.js')
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function createAppflowProjectFixture(root: string, options: { secretToken?: string, channels?: string[] } = {}) {
  const secretToken = options.secretToken ?? 'super-secret-mcp-token'
  const channels = options.channels ?? ['Production', 'Staging']
  const projectDir = join(root, 'mobile-app')
  mkdirSync(projectDir, { recursive: true })

  writeFileSync(join(projectDir, 'package.json'), JSON.stringify({
    name: 'example-appflow-mcp',
    version: '1.0.0',
    dependencies: {
      '@capacitor/core': '^7.1.0',
      '@capacitor/live-updates': '^0.4.0',
    },
  }, null, 2))

  writeFileSync(join(projectDir, 'capacitor.config.json'), JSON.stringify({
    appId: 'com.example.appflowmcp',
    appName: 'AppflowMcp',
    webDir: 'dist',
    plugins: {
      LiveUpdates: {
        appId: 'abc12345',
        channel: 'Production',
        autoUpdateMethod: 'background',
        maxVersions: 2,
      },
    },
    server: {
      headers: {
        Authorization: `Bearer ${secretToken}`,
      },
    },
  }, null, 2))

  const exportZipPath = join(projectDir, 'appflow-export.zip')
  const zip = new AdmZip()
  zip.addFile('apps.json', Buffer.from(JSON.stringify({
    apps: [
      {
        id: 'abc12345',
        name: 'AppflowMcp',
        bundleId: 'com.example.appflowmcp',
        channels,
      },
    ],
  }), 'utf8'))
  zip.writeZip(exportZipPath)

  return { projectDir, exportZipPath, secretToken }
}

async function withMcpClient<T>(
  options: { cwd: string, env?: Record<string, string> },
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  if (!existsSync(bundlePath))
    throw new Error(`dist/index.js not found at ${bundlePath}. Run "bun run build" first.`)

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bundlePath, 'mcp'],
    cwd: options.cwd,
    env: {
      ...process.env,
      CAPGO_DISABLE_TELEMETRY: '1',
      CAPGO_DISABLE_POSTHOG: '1',
      ...options.env,
    },
    stderr: 'pipe',
  })
  const client = new Client({ name: 'capgo-mcp-migrate-test', version: '0.0.0' })
  try {
    await client.connect(transport)
    return await fn(client)
  }
  finally {
    await client.close().catch(() => {})
  }
}

interface MockApiState {
  minCliVersion?: string
  minCliVersionReason?: string
  configStatus?: number
  existingChannels: Array<{ id: number, name: string, public?: boolean }>
  conflictChannels: Set<string>
  failCreateChannels: Set<string>
  channelPosts: Array<Record<string, unknown>>
  requests: Array<{ method: string, url: string }>
}

async function startMockCapgoApi(state: MockApiState) {
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req)
      body += chunk.toString()
    const method = req.method ?? 'GET'
    const url = req.url ?? '/'
    state.requests.push({ method, url })
    res.setHeader('Content-Type', 'application/json')

    if (url.startsWith('/private/config')) {
      if (state.configStatus && state.configStatus >= 400) {
        res.statusCode = state.configStatus
        res.end(JSON.stringify({ error: 'service_unavailable' }))
        return
      }
      res.end(JSON.stringify({
        ...(state.minCliVersion ? { minCliVersion: state.minCliVersion } : {}),
        ...(state.minCliVersionReason ? { minCliVersionReason: state.minCliVersionReason } : {}),
      }))
      return
    }

    if (url.startsWith('/private/cli/preflight')) {
      res.end(JSON.stringify({
        user_id: '00000000-0000-0000-0000-000000000001',
        org_id: '00000000-0000-0000-0000-000000000002',
        app_id: 'com.example.appflowmcp',
        trial_days_left: null,
        warnings: [],
      }))
      return
    }

    if (url.startsWith('/private/cli/channels')) {
      const parsed = new URL(url, 'http://127.0.0.1')
      const name = parsed.searchParams.get('name')
      const matched = name
        ? state.existingChannels.filter(ch => ch.name === name)
        : state.existingChannels
      res.end(JSON.stringify(matched))
      return
    }

    if (url.startsWith('/channel') && method === 'GET') {
      res.end(JSON.stringify(state.existingChannels))
      return
    }

    if (url === '/channel' && method === 'POST') {
      const payload = JSON.parse(body || '{}') as Record<string, unknown>
      state.channelPosts.push(payload)
      const channelName = String(payload.channel ?? '')
      if (state.failCreateChannels.has(channelName)) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: 'internal_error', message: `Failed to create ${channelName}` }))
        return
      }
      if (payload.create_only === true && (state.conflictChannels.has(channelName) || state.existingChannels.some(ch => ch.name === channelName))) {
        res.statusCode = 409
        res.end(JSON.stringify({
          error: 'channel_exists',
          message: 'Channel already exists',
          moreInfo: { app_id: payload.app_id, channel: channelName, exists: true },
        }))
        return
      }
      state.existingChannels.push({
        id: state.existingChannels.length + 1,
        name: channelName,
        public: Boolean(payload.public),
      })
      res.end(JSON.stringify({ status: 'ok' }))
      return
    }

    res.end('{}')
  })

  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', () => resolveListen()))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('Failed to bind mock HTTP server')

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolveClose) => {
      server.closeAllConnections()
      server.close(() => resolveClose())
    }),
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir)
      rmSync(dir, { recursive: true, force: true })
  }
})

describe('MCP tool capgo_migrate_appflow', () => {
  it('is listed in tools/list with valid schema, annotations, and no forbidden host fields', async () => {
    const root = makeTempDir('capgo-mcp-migrate-list-')
    await withMcpClient({ cwd: root }, async (client) => {
      const { tools } = await client.listTools({})
      const tool = tools.find(entry => entry.name === 'capgo_migrate_appflow')
      expect(tool).toBeDefined()

      const properties = Object.keys(tool!.inputSchema?.properties ?? {})
      expect(properties).toEqual(expect.arrayContaining([
        'projectDir',
        'cwd',
        'exportPath',
        'apply',
        'createChannels',
        'appId',
      ]))
      for (const forbidden of ['apiHost', 'filesHost', 'supaHost', 'supaAnon', 'apikey'])
        expect(properties).not.toContain(forbidden)

      expect(tool!.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      })
    })
  })

  it('runs a safe dry-run without modifying files, calling the API, leaking secrets, or polluting stdout', async () => {
    const root = makeTempDir('capgo-mcp-migrate-dry-')
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    const { projectDir, exportZipPath, secretToken } = createAppflowProjectFixture(root)
    const beforeConfig = readFileSync(join(projectDir, 'capacitor.config.json'), 'utf8')

    const apiState: MockApiState = {
      existingChannels: [],
      conflictChannels: new Set(),
      failCreateChannels: new Set(),
      channelPosts: [],
      requests: [],
    }
    const api = await startMockCapgoApi(apiState)

    try {
      await withMcpClient({
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          CAPGO_TOKEN: '',
          CAPGO_API_HOST: api.baseUrl,
        },
      }, async (client) => {
        const result = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: {
            projectDir,
            exportPath: exportZipPath,
            createChannels: true, // dry-run must stay read-only and non-error even with createChannels=true
          },
        })

        expect(result.isError).toBeFalsy()
        expect(result.content).toHaveLength(2)

        const summaryText = (result.content[0] as { type: string, text: string }).text
        const jsonText = (result.content[1] as { type: string, text: string }).text
        expect(summaryText).toContain('dry-run')
        expect(summaryText).not.toContain(secretToken)
        expect(jsonText).not.toContain(secretToken)

        const parsed = JSON.parse(jsonText)
        expect(parsed.mode).toBe('dry-run')
        expect(parsed.configWritten).toBe(false)
        expect(parsed.plan.hasAppflowSignals).toBe(true)
        expect(parsed.plan.capgoAppId).toBe('com.example.appflowmcp')
        expect(parsed.plan.channels).toEqual(['Production', 'Staging'])
        expect(parsed.plan.configPatch.diff).toContain('"CapacitorUpdater"')
        expect(parsed.plan.configPatch.diff).not.toContain(secretToken)
        expect(parsed.plan.configPatch.originalContent).toBeUndefined()
        expect(parsed.plan.configPatch.updatedContent).toBeUndefined()
        expect(parsed.channelResults.every((c: { status: string }) => c.status === 'skipped')).toBe(true)
      })

      expect(readFileSync(join(projectDir, 'capacitor.config.json'), 'utf8')).toBe(beforeConfig)
      expect(apiState.requests).toHaveLength(0)
    }
    finally {
      await api.close()
    }
  })

  it('enforces minCliVersion before apply and writes safe CapacitorUpdater config while redacting secrets', async () => {
    const root = makeTempDir('capgo-mcp-migrate-apply-')
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    const { projectDir, secretToken } = createAppflowProjectFixture(root)
    const beforeConfig = readFileSync(join(projectDir, 'capacitor.config.json'), 'utf8')

    // First verify minCliVersion gate blocks --apply before writing files
    const blockedApi = await startMockCapgoApi({
      minCliVersion: '99.0.0',
      minCliVersionReason: 'Test minimum CLI version gate',
      existingChannels: [],
      conflictChannels: new Set(),
      failCreateChannels: new Set(),
      channelPosts: [],
      requests: [],
    })

    try {
      await withMcpClient({
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          CAPGO_TOKEN: '',
          CAPGO_API_HOST: blockedApi.baseUrl,
        },
      }, async (client) => {
        const blockedResult = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir, apply: true },
        })
        expect(blockedResult.isError).toBe(true)
        expect(readFileSync(join(projectDir, 'capacitor.config.json'), 'utf8')).toBe(beforeConfig)
      })
    }
    finally {
      await blockedApi.close()
    }

    // Now verify apply writes CapacitorUpdater safely and redacts secrets in MCP output
    const okApi = await startMockCapgoApi({
      existingChannels: [],
      conflictChannels: new Set(),
      failCreateChannels: new Set(),
      channelPosts: [],
      requests: [],
    })

    try {
      await withMcpClient({
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          CAPGO_TOKEN: '',
          CAPGO_API_HOST: okApi.baseUrl,
        },
      }, async (client) => {
        const result = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir, apply: true },
        })
        expect(result.isError).toBeFalsy()
        expect(result.content).toHaveLength(2)

        const summaryText = (result.content[0] as { type: string, text: string }).text
        const jsonText = (result.content[1] as { type: string, text: string }).text
        expect(summaryText).toContain('Config updated:')
        expect(summaryText).not.toContain(secretToken)
        expect(jsonText).not.toContain(secretToken)

        const parsed = JSON.parse(jsonText)
        expect(parsed.mode).toBe('apply')
        expect(parsed.configWritten).toBe(true)
        expect(parsed.configWrittenPath).toBe(join(projectDir, 'capacitor.config.json'))
      })

      const writtenConfig = JSON.parse(readFileSync(join(projectDir, 'capacitor.config.json'), 'utf8'))
      expect(writtenConfig.server.headers.Authorization).toBe(`Bearer ${secretToken}`)
      expect(writtenConfig.plugins.CapacitorUpdater).toMatchObject({
        autoUpdate: true,
        defaultChannel: 'Production',
        autoDeleteFailed: true,
        autoDeletePrevious: true,
      })
    }
    finally {
      await okApi.close()
    }
  })

  it('creates missing channels atomically with create_only=true and preserves existing channels', async () => {
    const root = makeTempDir('capgo-mcp-migrate-channels-')
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    const { projectDir, exportZipPath } = createAppflowProjectFixture(root, {
      channels: ['Production', 'Staging', 'Beta'],
    })

    const apiState: MockApiState = {
      existingChannels: [{ id: 1, name: 'Production', public: true }],
      conflictChannels: new Set(['Beta']), // simulate concurrent creation returning 409 channel_exists
      failCreateChannels: new Set(),
      channelPosts: [],
      requests: [],
    }
    const api = await startMockCapgoApi(apiState)

    try {
      await withMcpClient({
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          CAPGO_TOKEN: 'example-mcp-migrate-token',
          CAPGO_API_HOST: api.baseUrl,
        },
      }, async (client) => {
        const result = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: {
            projectDir,
            exportPath: exportZipPath,
            apply: true,
            createChannels: true,
          },
        })
        expect(result.isError).toBeFalsy()
        const parsed = JSON.parse((result.content[1] as { type: string, text: string }).text)
        expect(parsed.mode).toBe('apply')
        expect(parsed.configWritten).toBe(true)
        expect(parsed.channelResults).toEqual([
          expect.objectContaining({ channel: 'Production', status: 'exists' }),
          expect.objectContaining({ channel: 'Staging', status: 'created' }),
          expect.objectContaining({ channel: 'Beta', status: 'exists' }),
        ])
      })

      // The worker pool preserves result order above, but concurrent POSTs can arrive in either order.
      expect(apiState.channelPosts.map(p => p.channel).sort()).toEqual(['Beta', 'Staging'])
      expect(apiState.channelPosts.every(p => p.create_only === true)).toBe(true)
    }
    finally {
      await api.close()
    }
  })

  it('sets isError=true when apply+createChannels fails due to missing auth, API error, or invalid exportPath', async () => {
    const root = makeTempDir('capgo-mcp-migrate-errors-')
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    const { projectDir, exportZipPath } = createAppflowProjectFixture(root)

    const apiState: MockApiState = {
      existingChannels: [],
      conflictChannels: new Set(),
      failCreateChannels: new Set(['Staging']),
      channelPosts: [],
      requests: [],
    }
    const api = await startMockCapgoApi(apiState)

    try {
      // 1. Missing auth on apply + createChannels -> isError: true with authentication guidance
      await withMcpClient({
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          CAPGO_TOKEN: '',
          CAPGO_API_HOST: api.baseUrl,
        },
      }, async (client) => {
        const noAuth = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir, apply: true, createChannels: true },
        })
        expect(noAuth.isError).toBe(true)
        const summaryText = (noAuth.content[0] as { type: string, text: string }).text
        expect(summaryText).toContain('How to fix (authentication)')
        const parsed = JSON.parse((noAuth.content[1] as { type: string, text: string }).text)
        expect(parsed.channelResults[0].status).toBe('skipped')

        // 2. Missing export file -> isError: true with guidance
        const badExport = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir, exportPath: join(projectDir, 'does-not-exist.zip') },
        })
        expect(badExport.isError).toBe(true)
        expect((badExport.content[0] as { type: string, text: string }).text).toContain('How to fix')
      })

      // 3. Channel creation API failure -> isError: true with failed outcome
      await withMcpClient({
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          CAPGO_TOKEN: 'example-mcp-migrate-token',
          CAPGO_API_HOST: api.baseUrl,
        },
      }, async (client) => {
        const failedCreate = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir, exportPath: exportZipPath, apply: true, createChannels: true },
        })
        expect(failedCreate.isError).toBe(true)
        const parsed = JSON.parse((failedCreate.content[1] as { type: string, text: string }).text)
        expect(parsed.channelResults).toEqual(expect.arrayContaining([
          expect.objectContaining({ channel: 'Production', status: 'created' }),
          expect.objectContaining({ channel: 'Staging', status: 'failed' }),
        ]))
      })
    }
    finally {
      await api.close()
    }
  })

  it('does not runtime-evaluate capacitor.config.js during MCP dry-run even when telemetry is enabled', async () => {
    const root = makeTempDir('capgo-mcp-migrate-telemetry-static-')
    const home = join(root, 'home')
    const projectDir = join(root, 'js-app')
    const markerPath = join(root, 'mcp-config-executed.marker')
    mkdirSync(home, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    writeFileSync(join(home, '.capgo'), 'capg_fake_mcp_telemetry_key\n')
    writeFileSync(join(projectDir, 'package.json'), JSON.stringify({
      name: 'mcp-static-js-app',
      dependencies: {
        '@capacitor/core': '^7.1.0',
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    writeFileSync(join(projectDir, 'capacitor.config.js'), `
const fs = require('node:fs');
console.log('LEAKED_MCP_STDOUT');
fs.writeFileSync(${JSON.stringify(markerPath)}, 'EXECUTED');
module.exports = {
  appId: 'com.example.mcpstatic',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'a1b2c3d4',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
  },
};
`)

    const apiState: MockApiState = {
      existingChannels: [],
      conflictChannels: new Set(),
      failCreateChannels: new Set(),
      channelPosts: [],
      requests: [],
    }
    const api = await startMockCapgoApi(apiState)

    try {
      await withMcpClient({
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          CAPGO_TOKEN: '',
          CAPGO_API_HOST: api.baseUrl,
          CAPGO_DISABLE_TELEMETRY: '0',
          CAPGO_DISABLE_POSTHOG: '0',
        },
      }, async (client) => {
        const result = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir },
        })
        expect(result.isError).toBeFalsy()
        const jsonText = (result.content[1] as { type: string, text: string }).text
        const parsed = JSON.parse(jsonText)
        expect(parsed.mode).toBe('dry-run')
        expect(parsed.plan.capgoAppId).toBe('com.example.mcpstatic')
        expect(parsed.plan.channels).toEqual(['Production'])
      })

      expect(existsSync(markerPath)).toBe(false)
    }
    finally {
      await api.close()
    }
  }, 15_000)

  it('does not runtime-evaluate capacitor.config.js during MCP apply/createChannels while enforcing minCliVersion', async () => {
    const root = makeTempDir('capgo-mcp-migrate-apply-static-')
    const home = join(root, 'home')
    const projectDir = join(root, 'js-apply-app')
    const markerPath = join(root, 'mcp-apply-config-executed.marker')
    mkdirSync(home, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    const apiState: MockApiState = {
      existingChannels: [],
      conflictChannels: new Set(),
      failCreateChannels: new Set(),
      channelPosts: [],
      requests: [],
    }
    const api = await startMockCapgoApi(apiState)

    writeFileSync(join(home, '.capgo'), 'capg_fake_mcp_apply_static_key\n')
    writeFileSync(join(projectDir, 'package.json'), JSON.stringify({
      name: 'mcp-apply-static-js-app',
      dependencies: {
        '@capacitor/core': '^7.1.0',
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    writeFileSync(join(projectDir, 'capacitor.config.js'), `
const fs = require('node:fs');
console.log('LEAKED_APPLY_STDOUT');
fs.writeFileSync(${JSON.stringify(markerPath)}, 'EXECUTED');
module.exports = {
  appId: 'com.example.mcpapplystatic',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'b2c3d4e5',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
    CapacitorUpdater: {
      localApi: ${JSON.stringify(api.baseUrl)},
    },
  },
};
`)

    try {
      const envWithoutHostOverride: Record<string, string> = {
        HOME: home,
        USERPROFILE: home,
        CAPGO_TOKEN: '',
        CAPGO_API_HOST: '',
        CAPGO_FILES_HOST: '',
        CAPGO_DISABLE_TELEMETRY: '0',
        CAPGO_DISABLE_POSTHOG: '0',
      }

      // 1a. MCP apply + createChannels refuses sending global ~/.capgo to an unconfirmed localApi host
      await withMcpClient({
        cwd: root,
        env: envWithoutHostOverride,
      }, async (client) => {
        const refused = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: {
            projectDir,
            apply: true,
            createChannels: true,
          },
        })
        expect(refused.isError).toBe(true)
        const refusedJsonText = (refused.content[1] as { type: string, text: string }).text
        expect(refusedJsonText).not.toContain('LEAKED_APPLY_STDOUT')
        const refusedParsed = JSON.parse(refusedJsonText)
        expect(refusedParsed.channelResults).toEqual([
          expect.objectContaining({
            channel: 'Production',
            status: 'failed',
            reason: expect.stringContaining('refused to send ambient saved credentials'),
          }),
        ])
      })
      expect(existsSync(markerPath)).toBe(false)
      expect(apiState.channelPosts).toEqual([])

      // 1b. With a project-local .capgo key, MCP apply + createChannels succeeds with pure JSON-RPC stdio and never executes capacitor.config.js
      writeFileSync(join(projectDir, '.capgo'), 'capg_project_local_mcp_apply_key\n')
      apiState.requests.length = 0
      await withMcpClient({
        cwd: root,
        env: envWithoutHostOverride,
      }, async (client) => {
        const result = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: {
            projectDir,
            apply: true,
            createChannels: true,
          },
        })
        expect(result.isError).toBeFalsy()
        const jsonText = (result.content[1] as { type: string, text: string }).text
        expect(jsonText).not.toContain('LEAKED_APPLY_STDOUT')
        const parsed = JSON.parse(jsonText)
        expect(parsed.mode).toBe('apply')
        expect(parsed.plan.capgoAppId).toBe('com.example.mcpapplystatic')
        expect(parsed.channelResults).toEqual([
          expect.objectContaining({ channel: 'Production', status: 'created' }),
        ])
      })

      expect(existsSync(markerPath)).toBe(false)
      expect(apiState.requests.some(r => r.url.startsWith('/private/config'))).toBe(true)
      expect(apiState.channelPosts.map(p => p.channel)).toEqual(['Production'])

      // 2. minCliVersion enforcement still blocks MCP apply against statically resolved localApi
      apiState.minCliVersion = '999.0.0'
      apiState.minCliVersionReason = 'MCP static host minCliVersion gate'
      apiState.requests.length = 0

      await withMcpClient({
        cwd: root,
        env: envWithoutHostOverride,
      }, async (client) => {
        const blocked = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: {
            projectDir,
            apply: true,
          },
        })
        expect(blocked.isError).toBe(true)
        const errorText = (blocked.content[0] as { type: string, text: string }).text
        expect(errorText).toContain('999.0.0')
        expect(errorText).not.toContain('LEAKED_APPLY_STDOUT')
      })

      expect(existsSync(markerPath)).toBe(false)
      expect(apiState.requests.some(r => r.url.startsWith('/private/config'))).toBe(true)
    }
    finally {
      await api.close()
    }
  }, 15_000)

  it('refuses MCP apply when CapacitorUpdater.localApi cannot be statically resolved unless CAPGO_API_HOST is set', async () => {
    const root = makeTempDir('capgo-mcp-migrate-unresolved-host-')
    const home = join(root, 'home')
    const projectDir = join(root, 'dynamic-host-app')
    mkdirSync(home, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    const apiState: MockApiState = {
      existingChannels: [],
      conflictChannels: new Set(),
      failCreateChannels: new Set(),
      channelPosts: [],
      requests: [],
    }
    const api = await startMockCapgoApi(apiState)

    writeFileSync(join(home, '.capgo'), 'capg_self_hosted_mcp_key\n')
    writeFileSync(join(projectDir, 'package.json'), JSON.stringify({
      name: 'mcp-dynamic-host-app',
      dependencies: {
        '@capacitor/core': '^7.1.0',
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    writeFileSync(join(projectDir, 'capacitor.config.ts'), `
const backend = ${JSON.stringify(api.baseUrl)};
export default {
  appId: 'com.example.mcpdynamichost',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'c3d4e5f6',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
    CapacitorUpdater: {
      localApi: backend,
    },
  },
};
`)

    const baseEnv: Record<string, string> = {
      HOME: home,
      USERPROFILE: home,
      CAPGO_TOKEN: '',
      CAPGO_API_HOST: '',
      CAPGO_FILES_HOST: '',
      CAPGO_DISABLE_TELEMETRY: '1',
      CAPGO_DISABLE_POSTHOG: '1',
    }

    try {
      // 1. Dry-run succeeds and reports hasUnresolvedApiHost: true; apply without CAPGO_API_HOST fails with isError: true and zero requests
      await withMcpClient({ cwd: root, env: baseEnv }, async (client) => {
        const dryRun = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir },
        })
        expect(dryRun.isError).toBeFalsy()
        const dryJson = JSON.parse((dryRun.content[1] as { type: string, text: string }).text)
        expect(dryJson.plan.detected.hasUnresolvedApiHost).toBe(true)

        const blocked = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir, apply: true, createChannels: true },
        })
        expect(blocked.isError).toBe(true)
        const summaryText = (blocked.content[0] as { type: string, text: string }).text
        expect(summaryText).toContain('CAPGO_API_HOST')
        const blockedJson = JSON.parse((blocked.content[1] as { type: string, text: string }).text)
        expect(blockedJson.applyError).toContain('CAPGO_API_HOST')
        expect(blockedJson.channelResults).toEqual([
          expect.objectContaining({ channel: 'Production', status: 'failed' }),
        ])
      })

      expect(apiState.requests).toEqual([])

      // 2. With CAPGO_API_HOST set in the MCP server environment, apply + createChannels succeeds against the explicit host
      await withMcpClient({
        cwd: root,
        env: { ...baseEnv, CAPGO_API_HOST: api.baseUrl },
      }, async (client) => {
        const applied = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir, apply: true, createChannels: true },
        })
        expect(applied.isError).toBeFalsy()
        const appliedJson = JSON.parse((applied.content[1] as { type: string, text: string }).text)
        expect(appliedJson.applyError).toBeUndefined()
        expect(appliedJson.channelResults).toEqual([
          expect.objectContaining({ channel: 'Production', status: 'created' }),
        ])
      })

      expect(apiState.requests.some(r => r.url.startsWith('/private/config'))).toBe(true)
      expect(apiState.channelPosts.map(p => p.channel)).toEqual(['Production'])
    }
    finally {
      await api.close()
    }
  })

  it('emits zero Capgo API requests on dry-run even with a saved key and telemetry enabled, while keeping telemetry and createOnly working for later MCP calls', async () => {
    const root = makeTempDir('capgo-mcp-migrate-notel-')
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    const { projectDir } = createAppflowProjectFixture(root)

    // Add a custom Cordova variable containing a secret to verify exclusion from MCP output
    writeFileSync(join(projectDir, 'package.json'), JSON.stringify({
      name: 'example-appflow-mcp-cordova',
      version: '1.0.0',
      dependencies: {
        '@capacitor/core': '^7.1.0',
        '@capacitor/live-updates': '^0.4.0',
      },
      cordova: {
        plugins: {
          'cordova-plugin-ionic': {
            APP_ID: 'abc12345',
            CHANNEL_NAME: 'Production',
            SECRET_TOKEN: 'raw-cordova-secret-mcp-value',
          },
        },
      },
    }, null, 2))

    const apiState: MockApiState = {
      existingChannels: [{ id: 1, name: 'Production', public: false }],
      conflictChannels: new Set(['Production']),
      failCreateChannels: new Set(),
      channelPosts: [],
      requests: [],
    }
    const api = await startMockCapgoApi(apiState)

    try {
      await withMcpClient({
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          CAPGO_TOKEN: 'ck_saved_mcp_test_key',
          CAPGO_API_HOST: api.baseUrl,
          CAPGO_DISABLE_TELEMETRY: '',
          CAPGO_DISABLE_POSTHOG: '',
        },
      }, async (client) => {
        // Wait briefly for any MCP Server Started startup telemetry to flush, then reset request log
        await new Promise(resolveWait => setTimeout(resolveWait, 150))
        apiState.requests.length = 0

        const dryRun = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir },
        })
        expect(dryRun.isError).toBeFalsy()
        const dryJsonText = (dryRun.content[1] as { type: string, text: string }).text
        expect(dryJsonText).not.toContain('raw-cordova-secret-mcp-value')
        expect(dryJsonText).not.toContain('SECRET_TOKEN')

        // Wait briefly to confirm no async telemetry or owner-lookup requests fire after dry-run
        await new Promise(resolveWait => setTimeout(resolveWait, 150))
        expect(apiState.requests).toEqual([])

        // Subsequent MCP tool call (capgo_add_channel with createOnly: true) still forwards createOnly and emits telemetry
        const addRes = await client.callTool({
          name: 'capgo_add_channel',
          arguments: {
            projectDir,
            appId: 'com.example.appflowmcp',
            channelId: 'Production',
            createOnly: true,
          },
        })
        expect(addRes.isError).toBeFalsy()
        expect((addRes.content[0] as { type: string, text: string }).text).toContain('already exists')
        expect(apiState.channelPosts).toEqual([
          expect.objectContaining({
            app_id: 'com.example.appflowmcp',
            channel: 'Production',
            create_only: true,
          }),
        ])

        // Wait briefly for MCP Tool Invoked telemetry event
        await new Promise(resolveWait => setTimeout(resolveWait, 150))
        expect(apiState.requests.some(r => r.url.startsWith('/private/events'))).toBe(true)
      })
    }
    finally {
      await api.close()
    }
  })

  it('refuses apply on /private/config 503 and catches a raised minCliVersion on a second apply in the same MCP server process', async () => {
    const root = makeTempDir('capgo-mcp-migrate-fresh-floor-')
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    const { projectDir } = createAppflowProjectFixture(root)
    const projectDir2 = join(root, 'mobile-app-2')
    mkdirSync(projectDir2, { recursive: true })
    writeFileSync(join(projectDir2, 'package.json'), JSON.stringify({
      name: 'example-appflow-mcp-2',
      version: '1.0.0',
      dependencies: { '@capacitor/core': '^7.1.0', '@capacitor/live-updates': '^0.4.0' },
    }, null, 2))
    const secondConfigBefore = JSON.stringify({
      appId: 'com.example.appflowmcp2',
      appName: 'AppflowMcp2',
      webDir: 'dist',
      plugins: {
        LiveUpdates: { appId: 'def67890', channel: 'Production', autoUpdateMethod: 'background' },
      },
    }, null, 2)
    writeFileSync(join(projectDir2, 'capacitor.config.json'), secondConfigBefore)

    const apiState: MockApiState = {
      configStatus: 503,
      existingChannels: [],
      conflictChannels: new Set(),
      failCreateChannels: new Set(),
      channelPosts: [],
      requests: [],
    }
    const api = await startMockCapgoApi(apiState)
    const firstConfigBefore = readFileSync(join(projectDir, 'capacitor.config.json'), 'utf8')

    try {
      await withMcpClient({
        cwd: root,
        env: {
          HOME: home,
          USERPROFILE: home,
          CAPGO_TOKEN: '',
          CAPGO_API_HOST: api.baseUrl,
        },
      }, async (client) => {
        // 1. 503 on /private/config must refuse apply before writing config
        const failed503 = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir, apply: true },
        })
        expect(failed503.isError).toBe(true)
        expect(readFileSync(join(projectDir, 'capacitor.config.json'), 'utf8')).toBe(firstConfigBefore)

        // 2. Backend recovers with no floor -> first apply succeeds
        apiState.configStatus = undefined
        const firstOk = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir, apply: true },
        })
        expect(firstOk.isError).toBeFalsy()
        expect(JSON.parse(readFileSync(join(projectDir, 'capacitor.config.json'), 'utf8')).plugins.CapacitorUpdater).toBeDefined()

        // 3. Backend raises minCliVersion while the SAME MCP server process stays alive -> second apply MUST be blocked (no stale cache!)
        apiState.minCliVersion = '99.0.0'
        apiState.minCliVersionReason = 'Raised floor mid-session'
        const secondBlocked = await client.callTool({
          name: 'capgo_migrate_appflow',
          arguments: { projectDir: projectDir2, apply: true },
        })
        expect(secondBlocked.isError).toBe(true)
        const errText = (secondBlocked.content[0] as { type: string, text: string }).text
        expect(errText).toContain('Raised floor mid-session')
        expect(errText).toContain('npx @capgo/cli@latest')
        expect(readFileSync(join(projectDir2, 'capacitor.config.json'), 'utf8')).toBe(secondConfigBefore)
      })
    }
    finally {
      await api.close()
    }
  })

  it('skips background onboarding checks when launching MCP from an executable-config project with a saved key', async () => {
    const root = makeTempDir('capgo-mcp-no-onboarding-')
    const home = join(root, 'home')
    const projectDir = join(root, 'exec-app')
    const markerPath = join(root, 'mcp-onboarding-executed.marker')
    mkdirSync(home, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    writeFileSync(join(home, '.capgo'), 'capg_saved_key_for_mcp_test\n')
    writeFileSync(join(projectDir, 'package.json'), JSON.stringify({
      name: 'mcp-exec-app',
      dependencies: {
        '@capacitor/core': '^7.0.0',
        '@capacitor/live-updates': '^0.4.0',
      },
    }, null, 2))
    writeFileSync(join(projectDir, 'capacitor.config.js'), `
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(markerPath)}, 'EXECUTED');
module.exports = {
  appId: 'com.example.mcpexec',
  appName: 'McpExec',
  webDir: 'dist',
  plugins: {
    LiveUpdates: {
      appId: 'abcd1234',
      channel: 'Production',
      autoUpdateMethod: 'background',
    },
  },
};
`)

    // Launch MCP directly with cwd = projectDir, a saved ~/.capgo key, and telemetry NOT disabled
    // so the background onboarding worker would start unless explicitly skipped for `mcp`.
    const cleanEnv: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined)
        cleanEnv[k] = v
    }
    delete cleanEnv.CAPGO_DISABLE_TELEMETRY
    delete cleanEnv.CAPGO_DISABLE_POSTHOG
    delete cleanEnv.CAPGO_TELEMETRY
    delete cleanEnv.DO_NOT_TRACK
    delete cleanEnv.CAPGO_TOKEN
    delete cleanEnv.CAPGO_API_HOST
    delete cleanEnv.CAPGO_FILES_HOST
    cleanEnv.HOME = home
    cleanEnv.USERPROFILE = home

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bundlePath, 'mcp'],
      cwd: projectDir,
      env: cleanEnv,
      stderr: 'pipe',
    })
    const client = new Client({ name: 'capgo-mcp-onboarding-guard-test', version: '0.0.0' })
    try {
      await client.connect(transport)
      const result = await client.callTool({
        name: 'capgo_migrate_appflow',
        arguments: { projectDir },
      })
      expect(result.isError).toBeFalsy()
      const parsed = JSON.parse((result.content[1] as { type: string, text: string }).text)
      expect(parsed.mode).toBe('dry-run')
      expect(parsed.plan.capgoAppId).toBe('com.example.mcpexec')
      // Give any background worker plenty of time to have run if it had been spawned.
      await new Promise(resolveDelay => setTimeout(resolveDelay, 300))
      expect(existsSync(markerPath)).toBe(false)
    }
    finally {
      await client.close().catch(() => {})
    }
  })
})
