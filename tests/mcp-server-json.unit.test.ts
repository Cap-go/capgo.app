import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MCP_SERVER_INFO } from '../supabase/functions/_backend/mcp/metadata.ts'
import { version as backendVersion } from '../supabase/functions/_backend/utils/version.ts'

interface ServerJson {
  $schema: string
  name: string
  title: string
  description: string
  version: string
  websiteUrl: string
  icons: unknown
  remotes: Array<{ type: string, url: string, headers?: Array<{ name: string, isSecret?: boolean, isRequired?: boolean }> }>
}

const readJson = <T>(path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T
const serverJson = readJson<ServerJson>('../server.json')
const packageJson = readJson<{ version: string }>('../package.json')

// server.json is the MCP Registry manifest for the hosted server. Publishing it stays manual:
// run `mcp-publisher validate` and `mcp-publisher publish` from the repo root after a release.
describe('hosted MCP registry server.json', () => {
  it.concurrent('tracks the Capgo release version', () => {
    expect(serverJson.version).toBe(packageJson.version)
    expect(serverJson.version).toBe(backendVersion)
  })

  it.concurrent('matches the identity the hosted server reports', () => {
    expect(serverJson).toMatchObject({
      name: MCP_SERVER_INFO.name,
      title: MCP_SERVER_INFO.title,
      description: MCP_SERVER_INFO.description,
      icons: MCP_SERVER_INFO.icons,
      version: MCP_SERVER_INFO.version,
    })
    expect(serverJson.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/)
  })

  it.concurrent('fits the registry limits and declares the public remote', () => {
    expect(serverJson.$schema).toBe('https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json')
    expect(serverJson.description.length).toBeGreaterThanOrEqual(1)
    expect(serverJson.description.length).toBeLessThanOrEqual(100)
    expect(serverJson.remotes).toHaveLength(1)
    expect(serverJson.remotes[0]).toMatchObject({ type: 'streamable-http', url: 'https://api.capgo.app/mcp' })
  })

  it.concurrent('declares the optional API key header as a secret', () => {
    const header = serverJson.remotes[0].headers?.find(item => item.name === 'Authorization')
    expect(header).toMatchObject({ isSecret: true, isRequired: false })
  })
})
