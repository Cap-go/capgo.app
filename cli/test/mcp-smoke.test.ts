import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

// Runs without any API key: stray stdout before login would break the JSON-RPC handshake.
test('the built MCP server starts on Node and lists its tools', async () => {
  const home = mkdtempSync(join(tmpdir(), 'capgo-mcp-smoke-'))
  const { CAPGO_TOKEN: _token, CAPGO_API_KEY: _key, ...env } = process.env as Record<string, string>
  const transport = new StdioClientTransport({
    command: 'node',
    args: [resolve(import.meta.dir, '../dist/index.js'), 'mcp'],
    cwd: home,
    env: { ...env, HOME: home, USERPROFILE: home },
    stderr: 'pipe',
  })
  let stderr = ''
  transport.stderr?.on('data', (chunk) => { stderr += chunk.toString() })
  const client = new Client({ name: 'capgo-mcp-test', version: '0.0.0' })
  const errors: Error[] = []
  client.onerror = error => errors.push(error)
  try {
    await client.connect(transport)
    const { tools } = await client.listTools({})
    const names = new Set(tools.map(tool => tool.name))
    const required = [
      'capgo_list_apps',
      'capgo_upload_bundle',
      'capgo_update_channel',
      'capgo_login',
      'capgo_whoami',
      'capgo_logout',
      'start_capgo_builder_onboarding',
      'capgo_builder_onboarding_next_step',
      'capgo_builder_onboarding_explain',
      'start_capgo_live_update_onboarding',
      'capgo_live_update_onboarding_next_step',
      'capgo_live_update_onboarding_explain',
    ]
    expect(required.filter(name => !names.has(name))).toEqual([])
    expect(errors).toEqual([])
    expect(stderr.includes('ENOENT') && stderr.includes('node_modules/@capacitor/cli')).toBe(false)
  }
  catch (error) {
    throw new Error(`${error}\n${stderr}`)
  }
  finally {
    await transport.close().catch(() => {})
    rmSync(home, { recursive: true, force: true })
  }
}, 20_000)
