import { describe, expect, it, vi } from 'vitest'

const pgQuery = vi.fn()
vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: vi.fn(async () => {}),
  getPgClient: vi.fn(async () => ({ query: pgQuery })),
  withPgTransaction: async (_pg: unknown, run: (tx: { query: typeof pgQuery }) => Promise<unknown>) => run({ query: pgQuery }),
}))

vi.mock('../supabase/functions/_backend/utils/cache.ts', () => ({
  CacheHelper: class {
    buildRequest(path: string, params: Record<string, string>) {
      return new Request(`https://example.com${path}?${new URLSearchParams(params)}`)
    }

    async matchJson() {
      return null
    }

    async putJson() {}
  },
}))

import { MCP_TOOLS } from '../supabase/functions/_backend/mcp/tools.ts'
import { app } from '../supabase/functions/_backend/private/doc_feedback.ts'
import {
  docFeedbackInputSchema,
  hashDocFeedbackMessage,
  normalizeDocFeedbackMessageForHash,
  normalizeDocFeedbackPage,
  scrubDocFeedbackText,
} from '../supabase/functions/_backend/utils/doc_agent_feedback.ts'

describe('doc agent feedback helpers', () => {
  it.concurrent('scrubs secrets and normalizes hashes', async () => {
    const raw = 'Email me at agent@example.com with capg_testsecret123 and Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
    const scrubbed = scrubDocFeedbackText(raw)
    expect(scrubbed).not.toContain('agent@example.com')
    expect(scrubbed).not.toContain('capg_testsecret123')
    expect(scrubbed).toContain('[redacted')
    const a = await hashDocFeedbackMessage('What is progressive rollout?')
    const b = await hashDocFeedbackMessage('  what   is   progressive   rollout?  ')
    expect(a).toBe(b)
    expect(normalizeDocFeedbackMessageForHash(' capGO ')).toBe('capgo')
  })

  it.concurrent('normalizes capgo docs paths', () => {
    expect(normalizeDocFeedbackPage('/docs/cli/reference/mcp/')).toEqual({
      pagePath: '/docs/cli/reference/mcp',
      pageUrl: 'https://capgo.app/docs/cli/reference/mcp',
    })
    expect(normalizeDocFeedbackPage('https://capgo.app/docs/live-updates/channels/#rollout')).toEqual({
      pagePath: '/docs/live-updates/channels',
      pageUrl: 'https://capgo.app/docs/live-updates/channels#rollout',
    })
    expect(() => normalizeDocFeedbackPage('https://example.com/docs/x')).toThrow('invalid_doc_page_host')
    expect(() => normalizeDocFeedbackPage('/pricing')).toThrow('invalid_doc_page_path')
  })

  it.concurrent('validates MCP payload bounds', () => {
    expect(docFeedbackInputSchema.safeParse({ page: '/docs/x', kind: 'question', message: 'ok' }).success).toBe(true)
    expect(docFeedbackInputSchema.safeParse({ page: '/docs/x', kind: 'nope', message: 'ok' }).success).toBe(false)
    expect(docFeedbackInputSchema.safeParse({ page: '/docs/x', kind: 'question', message: '' }).success).toBe(false)
  })

  it.concurrent('registers capgo_submit_doc_feedback on the hosted MCP server', () => {
    const tool = MCP_TOOLS.find(entry => entry.name === 'capgo_submit_doc_feedback')
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false })
    expect(tool?.inputSchema.safeParse({ page: '/docs/x', kind: 'bug', message: 'missing step' }).success).toBe(true)
  })
})

describe('capgo_submit_doc_feedback tool', () => {
  it.concurrent('stores feedback and returns structured ack', async () => {
    pgQuery.mockImplementation(async (text: string) => {
      if (text.includes('pg_advisory'))
        return { rows: [] }
      if (text.includes('SELECT "id"'))
        return { rows: [] }
      if (text.includes('INSERT'))
        return { rows: [{ id: '11111111-1111-4111-8111-111111111111' }] }
      return { rows: [] }
    })
    const tool = MCP_TOOLS.find(entry => entry.name === 'capgo_submit_doc_feedback')!
    const { Context } = await import('hono')
    const result = await tool.run({
      page: '/docs/cli/reference/mcp/',
      kind: 'question',
      message: 'Where is the OAuth callback URL documented?',
    }, {
      caller: { userId: 'user-1', apikeyId: 9, apikeyName: 'k', apikeyExpiresAt: null },
      call: async () => ({ ok: true, status: 200, data: {} }),
      hono: new Context(new Request('https://api.capgo.app/mcp')),
    })
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toEqual({
      id: '11111111-1111-4111-8111-111111111111',
      deduplicated: false,
      repeatCount: 1,
    })
  })
})

describe('POST /private/docs/feedback', () => {
  it.concurrent('rejects invalid bodies', async () => {
    const response = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: '/docs/x', kind: 'question' }),
    })
    expect(response.status).toBe(400)
  })
})