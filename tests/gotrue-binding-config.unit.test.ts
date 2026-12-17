import { describe, expect, it } from 'vitest'
import { modes as apiModes } from '../cloudflare_workers/api/cloudflare.config.ts'
import { modes as filesModes } from '../cloudflare_workers/files/cloudflare.config.ts'
import { modes as mcpModes } from '../cloudflare_workers/mcp/cloudflare.config.ts'

// These Workers verify JWTs (JWKS, GoTrue /user) through gotrueFetch, which
// fails without the GOTRUE binding everywhere but the local stack.
const JWT_WORKERS = { api: apiModes, files: filesModes, mcp: mcpModes }

const PROD_MODES = Object.entries(JWT_WORKERS).flatMap(([worker, modes]) =>
  Object.entries(modes)
    .filter(([mode]) => mode === 'prod' || mode === 'selfhost')
    .map(([mode, config]) => ({ worker, mode, env: config.env as Record<string, unknown> })))

describe('GOTRUE binding on prod Workers that verify JWTs', () => {
  it.each(PROD_MODES)('$worker $mode binds GOTRUE', ({ env }) => {
    expect(env.GOTRUE).toBeDefined()
  })

  it('covers api, files and mcp prod and the selfhost api and files', () => {
    expect(PROD_MODES.map(({ worker, mode }) => `${worker}:${mode}`)).toEqual(['api:prod', 'api:selfhost', 'files:prod', 'files:selfhost', 'mcp:prod'])
  })
})
