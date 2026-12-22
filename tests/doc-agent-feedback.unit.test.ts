import { describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const pgQuery = vi.fn()
const pgClient = mockPgClient((sql, values) => pgQuery(sql, values ? [...values] : []))
vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: vi.fn(async () => {}),
  getPgClient: vi.fn(async () => pgClient),
  withPgTransaction: async (_pg: unknown, run: (tx: typeof pgClient) => Promise<unknown>) => run(pgClient),
}))

const cacheStore = new Map<string, unknown>()
const cachePuts: Array<{ key: string, payload: unknown, ttlSeconds: number, timeoutMs?: number }> = []
const quotaCacheUnavailable = { active: false }
const quotaCacheWriteFails = { active: false }
vi.mock('../supabase/functions/_backend/utils/cache.ts', () => {
  const CACHE_QUOTA_READ_UNAVAILABLE = Symbol('cache-quota-read-unavailable')
  return {
    CACHE_QUOTA_READ_UNAVAILABLE,
    CacheHelper: class {
      buildRequest(path: string, params: Record<string, string>) {
        return new Request(`https://example.com${path}?${new URLSearchParams(params)}`)
      }

      async matchJson(key: Request) {
        if (quotaCacheUnavailable.active)
          return null
        return cacheStore.get(key.url) ?? null
      }

      async matchJsonForQuota(key: Request) {
        if (quotaCacheUnavailable.active)
          return CACHE_QUOTA_READ_UNAVAILABLE
        return cacheStore.get(key.url) ?? null
      }

      async putJson(key: Request, payload: unknown, ttlSeconds: number, options?: { timeoutMs?: number }) {
        if (quotaCacheWriteFails.active)
          return false
        cacheStore.set(key.url, payload)
        cachePuts.push({ key: key.url, payload, ttlSeconds, timeoutMs: options?.timeoutMs })
        return true
      }
    },
  }
})

const VALID_KEY = 'capgo_11111111-1111-4111-8111-111111111111'
const ALLOWED_ORG = '22222222-2222-4222-8222-222222222222'
const OTHER_ORG = '33333333-3333-4333-8333-333333333333'
vi.mock('../supabase/functions/_backend/utils/supabase.ts', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkKey: vi.fn(async (_c: unknown, key: string) => key === VALID_KEY ? { id: 7, user_id: 'user-7', key, rbac_id: null } : null),
}))
vi.mock('../supabase/functions/_backend/utils/rbac.ts', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermission: vi.fn(async (_c: unknown, permission: string, scope: { orgId?: string }) => permission === 'org.read' && scope.orgId === ALLOWED_ORG),
}))

import { MCP_TOOLS } from '../supabase/functions/_backend/mcp/tools.ts'
import { sha256Hex } from '../supabase/functions/_backend/mcp/oauth_utils.ts'
import { app } from '../supabase/functions/_backend/private/doc_feedback.ts'
import {
  docFeedbackInputSchema,
  hashDocFeedbackMessage,
  normalizeDocFeedbackMessageForHash,
  normalizeDocFeedbackPage,
  bumpDocFeedbackRateLimit,
  isDocFeedbackRateLimited,
  scrubDocFeedbackText,
} from '../supabase/functions/_backend/utils/doc_agent_feedback.ts'
import { isSecretBodyRoute } from '../supabase/functions/_backend/utils/sensitive_url.ts'

function fakeContext(headers: Record<string, string> = {}) {
  return { req: { url: 'https://api.capgo.app/private/docs/feedback', header: (name: string) => headers[name.toLowerCase()] } } as never
}

describe('doc agent feedback helpers', () => {
  it.concurrent('scrubs secrets and normalizes hashes', async () => {
    const raw = 'Email me at agent@example.com with Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
    const scrubbed = scrubDocFeedbackText(raw)
    expect(scrubbed).not.toContain('agent@example.com')
    expect(scrubbed).toContain('[redacted')
    const a = await hashDocFeedbackMessage('What is progressive rollout?')
    const b = await hashDocFeedbackMessage('  what   is   progressive   rollout?  ')
    expect(a).toBe(b)
    expect(normalizeDocFeedbackMessageForHash(' capGO ')).toBe('capgo')
  })

  it.concurrent.each([
    ['command line', 'npx @capgo/cli@latest init capgo_00000000-0000-4000-8000-000000000000 com.example.app'],
    ['env assignment', 'export CAPGO_KEY=capgo_00000000-0000-4000-8000-000000000000'],
    ['header', 'curl -H "capgkey: capgo_00000000-0000-4000-8000-000000000000" https://api.capgo.app/app/'],
    ['prose', 'My key capgo_00000000-0000-4000-8000-000000000000 got rejected.'],
  ])('scrubs a real-shaped capgo_ API key in %s', (_label, raw) => {
    // Synthetic key in the issued `capgo_${crypto.randomUUID()}` shape, never a real credential.
    const scrubbed = scrubDocFeedbackText(raw)
    expect(scrubbed).not.toContain('00000000-0000-4000-8000-000000000000')
    expect(scrubbed).not.toMatch(/capgo_[0-9a-f-]{16,}/i)
    expect(scrubbed).toContain('[redacted')
  })

  it.concurrent.each([
    ['opaque bearer token', 'Authorization: Bearer opaque-demo-value-123', 'opaque-demo-value-123'],
    ['quoted JSON password', '{"password":"example-secret-1"}', 'example-secret-1'],
    ['quoted JSON api_key with spaces', '{ "api_key" : "example secret 2" }', 'example secret 2'],
    ['single quoted token', "token: 'example-secret-3'", 'example-secret-3'],
    ['plain assignment', 'password=example-secret-4', 'example-secret-4'],
    ['escaped quote inside JSON password', '{"password":"abc\\"example-secret-5"}', 'example-secret-5'],
    ['env style AWS secret', 'AWS_SECRET_ACCESS_KEY=abcd1234EFGH5678ijkl9012MNOP3456qrst', 'abcd1234EFGH5678ijkl9012MNOP3456qrst'],
    ['env style GitHub token', 'export GITHUB_TOKEN=example-secret-6', 'example-secret-6'],
  ])('scrubs %s', (_label, raw, secret) => {
    const scrubbed = scrubDocFeedbackText(raw)
    expect(scrubbed).not.toContain(secret)
    expect(scrubbed).toContain('[redacted')
  })

  it.concurrent.each([
    ['token run', 'token'.repeat(800)],
    ['password run with spaces', 'password '.repeat(440)],
    ['quoted token run', '"token'.repeat(660)],
    ['env name run', 'AWS_SECRET_ACCESS_KEY_'.repeat(180)],
    ['hyphenated api-key run', 'api-key-'.repeat(500)],
  ])('scrubs a 4000 character %s without catastrophic backtracking', (_label, raw) => {
    const message = raw.slice(0, 4000)
    const started = performance.now()
    for (let i = 0; i < 5; i++)
      scrubDocFeedbackText(message)
    // The old nested field pattern took over a second for one 2000 character run.
    expect(performance.now() - started).toBeLessThan(250)
  })

  it.concurrent('scrubs a large input in linear time', () => {
    const small = 'token'.repeat(800)
    const large = 'token'.repeat(8000)
    const time = (value: string) => {
      const started = performance.now()
      scrubDocFeedbackText(value)
      return performance.now() - started
    }
    time(small)
    const largeMs = time(large)
    // 40000 characters must stay far below what quadratic backtracking needs (minutes).
    expect(largeMs).toBeLessThan(500)
  })

  it.concurrent.each([
    ['object under a secret field', '{"credentials":{"password":"demo secret tail"}}', 'secret tail'],
    ['array under a secret field', '{"tokens":["first-secret","second-secret"]}', 'second-secret'],
    ['quoted bracket inside the secret object', '{"credentials":{"note":"}","password":"after-bracket"}}', 'after-bracket'],
    ['unbalanced secret object', 'credentials: {"password":"open-ended-secret"', 'open-ended-secret'],
  ])('redacts a whole %s', (_label, raw, secret) => {
    const scrubbed = scrubDocFeedbackText(raw)
    expect(scrubbed).not.toContain(secret)
    expect(scrubbed).toContain('[redacted]')
  })

  it.concurrent.each([
    ['unclosed double quote', 'password: "demo secret tail', 'secret tail'],
    ['unclosed single quote', "token='demo secret tail", 'secret tail'],
    ['escaped final quote', 'password: "demo secret tail\\"', 'secret tail'],
    ['PEM after a field', 'private_key=-----BEGIN PRIVATE KEY-----\nQUJDREVGR0g=\n-----END PRIVATE KEY----- after', 'QUJDREVGR0g='],
    ['PEM after a field without END', 'private_key=-----BEGIN PRIVATE KEY-----\nQUJDREVGR0g=', 'QUJDREVGR0g='],
    ['standalone PEM', 'my key is -----BEGIN RSA PRIVATE KEY-----\nQUJDREVGR0g=\n-----END RSA PRIVATE KEY----- thanks', 'QUJDREVGR0g='],
  ])('redacts the whole value for %s', (_label, raw, secret) => {
    const scrubbed = scrubDocFeedbackText(raw)
    expect(scrubbed).not.toContain(secret)
    expect(scrubbed).not.toContain('END PRIVATE KEY')
    expect(scrubbed).toContain('[redacted')
  })

  it.concurrent.each([
    ['literal block', 'password: |\n  demo-secret\n  secret-tail', ['demo-secret', 'secret-tail']],
    ['folded block with chomping', 'token: >-\n  demo-secret\n  secret-tail', ['demo-secret', 'secret-tail']],
    ['block with indent indicator and comment', 'api_key: |2+ # keep\n    demo-secret\n\n    secret-tail', ['demo-secret', 'secret-tail']],
    ['tagged quoted value', 'password: !!str "demo secret tail"', ['demo', 'secret', 'tail']],
    ['anchored block', 'password: &p |\n  demo-secret\n  secret-tail', ['demo-secret', 'secret-tail']],
    ['tag and anchor before a block', 'token: !!str &p >-\n  demo-secret', ['demo-secret']],
    ['anchored plain value', 'api_key: &k demo-secret', ['demo-secret']],
    ['bare anchor or tag as the value', 'password=&demosecret', ['demosecret']],
    ['nested key', 'db:\n  password: |\n    demo-secret\n    secret-tail\nname: ok', ['demo-secret', 'secret-tail']],
  ])('redacts the whole YAML block scalar for %s', (_label, raw, secrets) => {
    const scrubbed = scrubDocFeedbackText(raw)
    for (const secret of secrets)
      expect(scrubbed).not.toContain(secret)
    expect(scrubbed).toContain('[redacted]')
  })

  it.concurrent('keeps lines after a YAML block scalar and ordinary pipes', () => {
    expect(scrubDocFeedbackText('password: |\n  demo-secret\nname: keep-me')).toContain('name: keep-me')
    expect(scrubDocFeedbackText('db:\n  password: |\n    demo-secret\n  name: keep-me')).toContain('name: keep-me')
    expect(scrubDocFeedbackText('title: |\n  plain text')).toContain('plain text')
  })

  it.concurrent('CodeRabbit scrub regression guards', () => {
    expect(scrubDocFeedbackText('password: user@example.test demo tail')).toBe('password: [redacted]')
    const pem = 'private_key=-----BEGIN PRIVATE KEY-----\nAAA\n-----END CERTIFICATE-----\n-----END PRIVATE KEY----- after'
    expect(scrubDocFeedbackText(pem)).toBe('private_key: [redacted] after')
    expect(scrubDocFeedbackText('credentials: {] "demo secret"} keep')).toBe('credentials: [redacted]')
    expect(scrubDocFeedbackText('{password: demo\n  secret tail, name: keep-me}')).toBe('{password: [redacted], name: keep-me}')
    expect(scrubDocFeedbackText('- password: demo\n  name: keep-me')).toBe('- password: [redacted]\n  name: keep-me')
    expect(scrubDocFeedbackText("password: 'abc\\'demo tail' keep")).toBe('password: [redacted] keep')
    expect(scrubDocFeedbackText('token=Bearer opaque-credential tail')).toBe('token: [redacted] tail')
    expect(scrubDocFeedbackText('password:\ntoken: demo')).toBe('password: [redacted]\ntoken: [redacted]')
    expect(scrubDocFeedbackText('{password:\n  demo phrase, name: keep-me}')).toBe('{password: [redacted], name: keep-me}')
    expect(scrubDocFeedbackText('{\n  password: demo\n  phrase, name: keep-me\n}')).toBe('{\n  password: [redacted], name: keep-me\n}')
    expect(scrubDocFeedbackText('password: Bearer demo\n  phrase')).toBe('password: [redacted]')
    expect(scrubDocFeedbackText('credentials: {"password": ] demo] secret-tail')).toBe('credentials: [redacted]')
    expect(scrubDocFeedbackText('{password:\n  "abc,def secret"}')).toBe('{password: [redacted]}')
    expect(scrubDocFeedbackText("note: don't\npassword: demo's secret tail")).toBe("note: don't\npassword: [redacted]")
    expect(scrubDocFeedbackText("config=$'password=demo secret tail'")).toBe('config=$\'[redacted]\'')
    expect(scrubDocFeedbackText("msg: rock 'n password=hunter2'tail more")).toBe('msg: rock \'n password: [redacted] more')
    expect(scrubDocFeedbackText('config = "password=first second"')).toBe('config = "[redacted]"')
  })

  it.concurrent('redacts a single-quoted YAML secret that contains a doubled apostrophe', () => {
    // YAML writes an apostrophe inside a single-quoted scalar as two apostrophes.
    const scrubbed = scrubDocFeedbackText("password: 'demo''secret tail' then keep-me")
    expect(scrubbed).not.toContain('secret')
    expect(scrubbed).not.toContain('tail')
    expect(scrubbed).toBe('password: [redacted] then keep-me')
    // Backslash escapes in single-quoted values from other formats keep working.
    expect(scrubDocFeedbackText("token='demo\\'secret tail' keep-me")).toBe('token: [redacted] keep-me')
    // An unclosed value after a doubled apostrophe is still redacted to the end.
    expect(scrubDocFeedbackText("password: 'demo''secret tail")).toBe('password: [redacted]')
  })

  it.concurrent.each([
    ['multi-word value', 'password: demo secret phrase\nname: keep-me', 'password: [redacted]\nname: keep-me'],
    ['nested key with a comment', 'db:\n  api_key: demo secret phrase # rotate\n  name: keep-me', 'db:\n  api_key: [redacted] # rotate\n  name: keep-me'],
    ['continuation lines', 'token: demo secret\n  phrase tail\nname: keep-me', 'token: [redacted]\nname: keep-me'],
    ['sequence item', '- password: demo secret phrase\n- name: keep-me', '- password: [redacted]\n- name: keep-me'],
    ['value on the next line', 'password:\n  demo secret phrase\nname: keep-me', 'password: [redacted]\nname: keep-me'],
  ])('redacts the whole unquoted YAML plain scalar for %s', (_label, raw, expected) => {
    expect(scrubDocFeedbackText(raw)).toBe(expected)
  })

  it.concurrent.each([
    ['first entry', '{password: demo secret tail, name: keep-me}', '{password: [redacted], name: keep-me}'],
    ['last entry', '{name: keep-me, password: demo secret tail}', '{name: keep-me, password: [redacted]}'],
    ['middle entry with trailing spaces', '{name: keep-me, token: demo secret tail   , other: keep-too}', '{name: keep-me, token: [redacted]   , other: keep-too}'],
    ['nested mapping', '{db: {api_key: demo secret tail, host: keep-me}, name: keep-too}', '{db: {api_key: [redacted], host: keep-me}, name: keep-too}'],
    ['mapping inside a sequence', '[{password: demo secret tail}, {name: keep-me}]', '[{password: [redacted]}, {name: keep-me}]'],
    ['single pair in a sequence', '[password: demo secret tail, keep-me]', '[password: [redacted], keep-me]'],
    ['apostrophe in a sibling value', "{note: don't, secret: demo secret tail}", "{note: don't, secret: [redacted]}"],
    ['multi-line flow mapping', '{\n  name: keep-me,\n  password: demo secret tail\n}', '{\n  name: keep-me,\n  password: [redacted]}'],
    ['comment after the value', '{password: demo secret tail # rotate\n}', '{password: [redacted] # rotate\n}'],
    ['YAML block mapping holding a flow mapping', 'db: {password: demo secret tail, name: keep-me}', 'db: {password: [redacted], name: keep-me}'],
  ])('redacts the whole plain value in a YAML flow mapping for %s', (_label, raw, expected) => {
    expect(scrubDocFeedbackText(raw)).toBe(expected)
  })

  it.concurrent.each([
    ['double-quoted closing brace', '{note: "}", password: demo secret tail}', '{note: "}", password: [redacted]}'],
    ['single-quoted closing brace', "{note: '}', password: demo secret tail}", "{note: '}', password: [redacted]}"],
    ['escaped double quote before a brace', '{note: "escaped \\"}", password: demo secret tail}', '{note: "escaped \\"}", password: [redacted]}'],
    ['doubled apostrophe before a brace', "{note: 'it''s }', password: demo secret tail}", "{note: 'it''s }', password: [redacted]}"],
    ['apostrophe in a plain sibling value', "{note: don't, password: demo secret tail}", "{note: don't, password: [redacted]}"],
    ['apostrophe inside a double-quoted value', "{note: \"don't }\", password: demo secret tail}", "{note: \"don't }\", password: [redacted]}"],
    ['comma and colon inside a double-quoted value', '{note: "a, b: c", password: demo secret tail}', '{note: "a, b: c", password: [redacted]}'],
    ['escaped backslash before the closing quote', '{note: "back\\\\slash", password: demo secret tail}', '{note: "back\\\\slash", password: [redacted]}'],
    ['quoted brace inside a nested mapping', '{outer: {note: "}"}, password: demo secret tail}', '{outer: {note: "}"}, password: [redacted]}'],
    ['quoted brace inside a flow sequence', '[{note: "}"}, {password: demo secret tail}]', '[{note: "}"}, {password: [redacted]}]'],
    ['double-quoted closing bracket', '{note: "]", password: demo secret tail}', '{note: "]", password: [redacted]}'],
  ])('ignores brackets inside quoted YAML flow scalars for %s', (_label, raw, expected) => {
    expect(scrubDocFeedbackText(raw)).toBe(expected)
  })

  it.concurrent('stops treating entries as YAML flow mapping keys once the flow collection is closed', () => {
    // The closing brace is a real delimiter here, so the password is an inline assignment and
    // keeps the inline behavior of ending at the first space.
    expect(scrubDocFeedbackText('{note: "ok"} password: not-flow')).toBe('{note: "ok"} password: [redacted]')
    expect(scrubDocFeedbackText('{note: ok} password: not-flow')).toBe('{note: ok} password: [redacted]')
    expect(scrubDocFeedbackText('{note: "}"} password: not-flow tail')).toBe('{note: "}"} password: [redacted] tail')
  })

  it.concurrent('redacts secret assignments nested inside another field quoted scalar', () => {
    expect(scrubDocFeedbackText('config="password=first second"')).toBe('config="[redacted]"')
  })

  it.concurrent('keeps prose and quoted values unchanged around YAML flow mappings', () => {
    expect(scrubDocFeedbackText('I set password: demo keep-this-prose')).toBe('I set password: [redacted] keep-this-prose')
    expect(scrubDocFeedbackText('one, password: demo keep-this-prose')).toBe('one, password: [redacted] keep-this-prose')
    expect(scrubDocFeedbackText('{PASSWORD=demo next, name: keep-me}')).toBe('{PASSWORD: [redacted] next, name: keep-me}')
    expect(scrubDocFeedbackText('{"password": "demo secret", "name": "keep-me"}')).toBe('{"password": [redacted], "name": "keep-me"}')
    expect(scrubDocFeedbackText('password: demo secret phrase\nname: keep-me')).toBe('password: [redacted]\nname: keep-me')
  })

  it.concurrent('scrubs many YAML flow mapping secrets in linear time', () => {
    const message = `{password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, password: demo secret, }`
    const started = performance.now()
    const scrubbed = scrubDocFeedbackText(message)
    expect(performance.now() - started).toBeLessThan(250)
    expect(scrubbed).not.toContain('demo')
  })

  it.concurrent('keeps text after an inline unquoted secret outside a YAML block mapping', () => {
    expect(scrubDocFeedbackText('I set password: demo and it failed')).toBe('I set password: [redacted] and it failed')
    expect(scrubDocFeedbackText('PASSWORD=demo next')).toBe('PASSWORD: [redacted] next')
  })

  it.concurrent('keeps text after a closed PEM block and leaves public certificates alone', () => {
    expect(scrubDocFeedbackText('-----BEGIN PRIVATE KEY-----\nQUJD\n-----END PRIVATE KEY----- after')).toBe('[redacted-private-key] after')
    const cert = '-----BEGIN CERTIFICATE-----\nTUlJQg==\n-----END CERTIFICATE-----'
    expect(scrubDocFeedbackText(cert)).toBe(cert)
  })

  it.concurrent('scrubs many PEM headers in linear time', () => {
    const message = '-----BEGIN PRIVATE KEY----- '.repeat(140)
    const started = performance.now()
    scrubDocFeedbackText(message)
    expect(performance.now() - started).toBeLessThan(250)
  })

  it.concurrent('scrubs nested secret containers in linear time', () => {
    const message = '"token":{'.repeat(444)
    const started = performance.now()
    scrubDocFeedbackText(message)
    expect(performance.now() - started).toBeLessThan(250)
  })

  it.concurrent('still scrubs a secret assignment nested in a non secret field', () => {
    const scrubbed = scrubDocFeedbackText('config="password=example-secret-7" other=1')
    expect(scrubbed).not.toContain('example-secret-7')
    expect(scrubbed).toContain('other=1')
  })

  it.concurrent('keeps MCP tool names readable', () => {
    const raw = 'capgo_submit_doc_feedback and capgo_search_docs were unclear'
    expect(scrubDocFeedbackText(raw)).toBe(raw)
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
    expect(normalizeDocFeedbackPage('/docs')).toEqual({ pagePath: '/docs', pageUrl: 'https://capgo.app/docs' })
    expect(() => normalizeDocFeedbackPage('/docs-other')).toThrow('invalid_doc_page_path')
    expect(() => normalizeDocFeedbackPage('https://example.com/docs/x')).toThrow('invalid_doc_page_host')
    // URL schemes are case-insensitive.
    expect(normalizeDocFeedbackPage('HTTPS://capgo.app/docs/cli')).toEqual({ pagePath: '/docs/cli', pageUrl: 'https://capgo.app/docs/cli' })
    expect(normalizeDocFeedbackPage('Http://www.capgo.app/docs/cli')).toEqual({ pagePath: '/docs/cli', pageUrl: 'https://capgo.app/docs/cli' })
    expect(() => normalizeDocFeedbackPage('HTTPS://example.com/docs/x')).toThrow('invalid_doc_page_host')
    expect(() => normalizeDocFeedbackPage('/pricing')).toThrow('invalid_doc_page_path')
  })

  it.concurrent('drops query strings and unsafe anchors from the stored page URL', () => {
    const fromQuery = normalizeDocFeedbackPage('/docs/cli/?token=example-secret&email=agent@example.com#install')
    expect(fromQuery).toEqual({ pagePath: '/docs/cli', pageUrl: 'https://capgo.app/docs/cli#install' })
    const fromHash = normalizeDocFeedbackPage('https://www.capgo.app/docs/cli#access_token=capgo_00000000-0000-4000-8000-000000000000')
    expect(fromHash.pageUrl).toBe('https://capgo.app/docs/cli')
    expect(JSON.stringify(fromHash)).not.toContain('capgo_0000')
    for (const hash of ['#capgo_00000000-0000-4000-8000-00000000aaaa', '#00000000-0000-4000-8000-00000000aaaa', '#abcdefghijklmnopqrstuvwxyz0123'])
      expect(normalizeDocFeedbackPage(`/docs/cli${hash}`).pageUrl).toBe('https://capgo.app/docs/cli')
    expect(normalizeDocFeedbackPage('/docs/cli#install-the-cli').pageUrl).toBe('https://capgo.app/docs/cli#install-the-cli')
  })

  it.concurrent.each([
    ['capgo key', '/docs/cli/capgo_00000000-0000-4000-8000-00000000aaaa'],
    ['bare uuid', '/docs/cli/00000000-0000-4000-8000-00000000aaaa'],
    ['long token', '/docs/cli/abcdefghijklmnopqrstuvwxyz0123'],
    ['email', '/docs/cli/agent@example.com'],
    ['encoded assignment', '/docs/cli/token%3Dexample-secret-8'],
  ])('redacts a secret-shaped %s path segment from page_path and page_url', (_label, page) => {
    const { pagePath, pageUrl } = normalizeDocFeedbackPage(`${page}/install`)
    expect(pagePath).toBe('/docs/cli/redacted/install')
    expect(pageUrl).toBe('https://capgo.app/docs/cli/redacted/install')
  })

  it.concurrent('keeps ordinary docs path segments', () => {
    expect(normalizeDocFeedbackPage('/docs/plugins/capacitor-updater/api').pagePath).toBe('/docs/plugins/capacitor-updater/api')
  })

  it.concurrent('treats doc feedback bodies as secret in error reports', () => {
    expect(isSecretBodyRoute('https://api.capgo.app/private/docs/feedback')).toBe(true)
    expect(isSecretBodyRoute('/private/docs/feedback-other')).toBe(false)
  })

  it.concurrent('accepts version strings only', () => {
    const base = { page: '/docs/x', kind: 'question', message: 'ok' }
    expect(docFeedbackInputSchema.safeParse({ ...base, cliVersion: '7.12.0', sdkVersion: '8.0.0-beta.1+build' }).success).toBe(true)
    expect(docFeedbackInputSchema.safeParse({ ...base, sdkVersion: 'token: abc' }).success).toBe(false)
  })

  it.concurrent('rejects unpaired surrogates in message and context but keeps emoji', () => {
    const base = { page: '/docs/x', kind: 'question', message: 'ok' }
    expect(docFeedbackInputSchema.safeParse({ ...base, message: 'bad \ud800' }).success).toBe(false)
    expect(docFeedbackInputSchema.safeParse({ ...base, context: '\udc00 lone low' }).success).toBe(false)
    expect(docFeedbackInputSchema.safeParse({ ...base, message: 'fine \u{1F600}', context: 'also \u{1F680}' }).success).toBe(true)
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

describe('doc feedback rate limit', () => {
  it('keeps the first window expiry instead of refreshing a full TTL', async () => {
    const limit = { max: 3, ttlSeconds: 3600 }
    const params = { ip: 'window-test' }
    const start = 1_000_000
    expect(await bumpDocFeedbackRateLimit(fakeContext(), '/rl/window', params, limit, start)).toBe(false)
    expect(await bumpDocFeedbackRateLimit(fakeContext(), '/rl/window', params, limit, start + 1_800_000)).toBe(false)
    const writes = cachePuts.filter(entry => entry.key.includes('/rl/window'))
    expect(writes.map(entry => entry.ttlSeconds)).toEqual([3600, 1800])
    expect(writes.map(entry => (entry.payload as { resetAt: number }).resetAt)).toEqual([start + 3_600_000, start + 3_600_000])
  })

  it('blocks over the limit without extending the window, then resets after expiry', async () => {
    const limit = { max: 2, ttlSeconds: 60 }
    const params = { ip: 'block-test' }
    const start = 5_000_000
    expect(await bumpDocFeedbackRateLimit(fakeContext(), '/rl/block', params, limit, start)).toBe(false)
    expect(await bumpDocFeedbackRateLimit(fakeContext(), '/rl/block', params, limit, start + 1000)).toBe(false)
    const writesBefore = cachePuts.filter(entry => entry.key.includes('/rl/block')).length
    expect(await bumpDocFeedbackRateLimit(fakeContext(), '/rl/block', params, limit, start + 2000)).toBe(true)
    expect(cachePuts.filter(entry => entry.key.includes('/rl/block')).length).toBe(writesBefore)
    expect(await bumpDocFeedbackRateLimit(fakeContext(), '/rl/block', params, limit, start + 61_000)).toBe(false)
  })

  it('bounds the counter write so a stalled cache cannot hold the request', async () => {
    await bumpDocFeedbackRateLimit(fakeContext(), '/rl/bounded-write', { ip: 'bounded-write' }, { max: 30, ttlSeconds: 60 })
    const put = cachePuts.find(entry => entry.key.includes('bounded-write'))
    expect(put?.timeoutMs).toBeGreaterThan(0)
    expect(put?.timeoutMs).toBeLessThanOrEqual(1000)
  })

  it('defers submission limits to Postgres when the edge counter write is not confirmed', async () => {
    const params = { ip: 'write-fail-test' }
    const start = 8_000_000
    expect(await bumpDocFeedbackRateLimit(fakeContext(), '/rl/write-fail', params, { max: 30, ttlSeconds: 60 }, start)).toBe(false)
    quotaCacheWriteFails.active = true
    try {
      expect(await bumpDocFeedbackRateLimit(fakeContext(), '/rl/write-fail', params, { max: 30, ttlSeconds: 60 }, start + 1000)).toBe(false)
    }
    finally {
      quotaCacheWriteFails.active = false
    }
  })

  it('fails closed when the key-lookup counter write is not confirmed', async () => {
    const params = { ip: 'key-lookup-write-fail' }
    const start = 8_100_000
    const limit = { max: 240, ttlSeconds: 3600 }
    const path = '/rate-limit/doc-feedback/key-lookup'
    expect(await bumpDocFeedbackRateLimit(fakeContext(), path, params, limit, start)).toBe(false)
    quotaCacheWriteFails.active = true
    try {
      expect(await bumpDocFeedbackRateLimit(fakeContext(), path, params, limit, start + 1000)).toBe(true)
    }
    finally {
      quotaCacheWriteFails.active = false
    }
  })

  it('fails closed when the quota cache cannot be read and does not reset the bucket', async () => {
    const params = { ip: 'cache-unavailable-test' }
    const start = 9_000_000
    await bumpDocFeedbackRateLimit(fakeContext(), '/rl/unavailable', params, { max: 30, ttlSeconds: 60 }, start)
    const cacheKey = [...cacheStore.keys()].find(url => url.includes('cache-unavailable-test'))!
    expect((cacheStore.get(cacheKey) as { count: number }).count).toBe(1)
    const putsBefore = cachePuts.length
    quotaCacheUnavailable.active = true
    try {
      expect(await bumpDocFeedbackRateLimit(fakeContext(), '/rl/unavailable', params, { max: 30, ttlSeconds: 60 }, start + 1000)).toBe(true)
      expect(cachePuts.length).toBe(putsBefore)
      expect((cacheStore.get(cacheKey) as { count: number }).count).toBe(1)
    }
    finally {
      quotaCacheUnavailable.active = false
    }
  })

  it('rate limits identical repeat submissions in the edge cache counter', async () => {
    const identity = { userId: null, orgId: null, apikeyId: null }
    const ctx = fakeContext({ 'cf-connecting-ip': '203.0.113.9' })
    const results: boolean[] = []
    for (let i = 0; i < 31; i++)
      results.push(await isDocFeedbackRateLimited(ctx, identity))
    expect(results.slice(0, 30).every(limited => !limited)).toBe(true)
    expect(results[30]).toBe(true)
  })

  it('rate limits anonymous callers with an unknown client IP in a shared bucket', async () => {
    const identity = { userId: null, orgId: null, apikeyId: null }
    const results: boolean[] = []
    for (let i = 0; i < 31; i++)
      results.push(await isDocFeedbackRateLimited(fakeContext(), identity))
    expect(results.slice(0, 30).every(limited => !limited)).toBe(true)
    expect(results[30]).toBe(true)
    expect(cachePuts.some(entry => entry.key.includes('/rate-limit/doc-feedback/ip?ip=unknown'))).toBe(true)
  })
})

describe('capgo_submit_doc_feedback tool', () => {
  it.concurrent('advertises the same version constraints as the endpoint', () => {
    const tool = MCP_TOOLS.find(entry => entry.name === 'capgo_submit_doc_feedback')!
    const base = { page: '/docs/cli', kind: 'question', message: 'version contract' }
    for (const bad of [{ cliVersion: '7.0.0 beta' }, { sdkVersion: '' }, { sdkVersion: '   ' }])
      expect(tool.inputSchema.safeParse({ ...base, ...bad }).success).toBe(false)
    expect(tool.inputSchema.safeParse(base).success).toBe(true)
    expect(tool.inputSchema.safeParse({ ...base, cliVersion: '7.0.0-beta.1', sdkVersion: '8.1.0+build.2' }).success).toBe(true)
  })

  it.concurrent('relays feedback through the private docs API', async () => {
    const tool = MCP_TOOLS.find(entry => entry.name === 'capgo_submit_doc_feedback')!
    let apiPath = ''
    const result = await tool.run({
      page: '/docs/cli/reference/mcp/',
      kind: 'question',
      message: 'Where is the OAuth callback URL documented?',
    }, {
      caller: { userId: 'user-1', apikeyId: 9, apikeyName: 'k', apikeyExpiresAt: null },
      call: async (request) => {
        apiPath = request.path
        return {
          ok: true,
          status: 200,
          data: { id: '11111111-1111-4111-8111-111111111111', deduplicated: false, repeatCount: 1 },
        }
      },
    })
    expect(apiPath).toBe('/private/docs/feedback')
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toEqual({
      data: {
        id: '11111111-1111-4111-8111-111111111111',
        deduplicated: false,
        repeatCount: 1,
      },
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

describe('POST /private/docs/feedback identity and errors', () => {
  const inserted: unknown[][] = []
  let recentRowCount = 0
  let dedupeHash = ''
  const quotaCalls: unknown[][] = []
  pgQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('pg_advisory_xact_lock'))
      return { rows: [{ pg_advisory_xact_lock: '' }] }
    // Only the quota upsert counts; the optional 1% cleanup DELETE is handled separately.
    if (sql.includes('INSERT INTO public.agent_doc_feedback_quota')) {
      quotaCalls.push(params)
      return { rows: [{ request_count: recentRowCount + 1 }] }
    }
    if (sql.includes('DELETE FROM public.agent_doc_feedback_quota'))
      return { rows: [] }
    if (sql.includes('SELECT id, repeat_count') && String(params[1]) === dedupeHash && params[2] == null)
      return { rows: [{ id: '55555555-5555-4555-8555-555555555555', repeat_count: 2 }] }
    if (sql.includes('SELECT id, repeat_count') && String(params[1]) === dedupeHash && params[2] === ALLOWED_ORG)
      return { rows: [] }
    if (sql.includes('INSERT INTO public.agent_doc_feedback')) {
      if (String(params[3]).includes('storage boom'))
        throw new Error('connection reset')
      inserted.push(params)
      return { rows: [{ id: '44444444-4444-4444-8444-444444444444' }] }
    }
    if (sql.includes('UPDATE public.agent_doc_feedback'))
      return { rows: [{ id: String(params[1]) }], rowCount: 1 }
    return { rows: [] }
  })

  function post(body: Record<string, unknown>, headers: Record<string, string>) {
    return app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ page: '/docs/x', kind: 'question', ...body }),
    })
  }

  it('drops an unverified orgId from anonymous callers', async () => {
    const response = await post({ message: 'anon org note', orgId: OTHER_ORG }, { 'cf-connecting-ip': '198.51.100.1' })
    expect(response.status).toBe(200)
    const row = inserted.find(params => params[3] === 'anon org note')
    expect(row?.[6]).toBeNull()
    expect(row?.[7]).toBeNull()
  })

  it('rejects an orgId the API key cannot read', async () => {
    const response = await post({ message: 'other org note', orgId: OTHER_ORG }, { capgkey: VALID_KEY })
    expect(response.status).toBe(403)
    expect(inserted.some(params => params[3] === 'other org note')).toBe(false)
  })

  it('stores an orgId the API key can read', async () => {
    const response = await post({ message: 'allowed org note', orgId: ALLOWED_ORG }, { capgkey: VALID_KEY })
    expect(response.status).toBe(200)
    const row = inserted.find(params => params[3] === 'allowed org note')
    expect(row?.[6]).toBe('user-7')
    expect(row?.[7]).toBe(ALLOWED_ORG)
    expect(row?.[8]).toBe(7)
  })

  it('routes storage failures through quickError as a 500', async () => {
    const response = await post({ message: 'storage boom' }, { 'cf-connecting-ip': '198.51.100.2' })
    expect(response.status).toBe(500)
  })

  it('does not dedupe the same message across different org scopes', async () => {
    const message = 'cross org dedupe note'
    dedupeHash = await hashDocFeedbackMessage(message)
    const anonymous = await post({ message }, { 'cf-connecting-ip': '198.51.100.50' })
    expect(anonymous.status).toBe(200)
    expect(await anonymous.json()).toMatchObject({ deduplicated: true, repeatCount: 3 })
    const orgScoped = await post({ message, orgId: ALLOWED_ORG }, { capgkey: VALID_KEY })
    expect(orgScoped.status).toBe(200)
    expect(await orgScoped.json()).toMatchObject({ deduplicated: false, repeatCount: 1 })
  })

  it('counts deduplicated submissions in the Postgres quota', async () => {
    dedupeHash = await hashDocFeedbackMessage('dedupe quota note')
    const before = quotaCalls.length
    const response = await post({ message: 'dedupe quota note' }, { 'cf-connecting-ip': '198.51.100.5' })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ deduplicated: true, repeatCount: 3 })
    expect(quotaCalls.length).toBe(before + 1)
    expect(String(quotaCalls.at(-1)?.[0])).toMatch(/^ip:/)
  })

  it('rejects deduplicated submissions over the Postgres quota too', async () => {
    recentRowCount = 30
    try {
      const response = await post({ message: 'dedupe quota note' }, { 'cf-connecting-ip': '198.51.100.6' })
      expect(response.status).toBe(429)
    }
    finally {
      recentRowCount = 0
    }
  })

  it('rejects inserts over the Postgres backstop limit even when the cache admits them', async () => {
    recentRowCount = 30
    try {
      const response = await post({ message: 'backstop note' }, { 'cf-connecting-ip': '198.51.100.4' })
      expect(response.status).toBe(429)
      expect(inserted.some(params => params[3] === 'backstop note')).toBe(false)
    }
    finally {
      recentRowCount = 0
    }
  })

  it('rejects inserts over the Postgres backstop when the edge counter write fails', async () => {
    recentRowCount = 30
    quotaCacheWriteFails.active = true
    try {
      const quotaBefore = quotaCalls.length
      const response = await post({ message: 'backstop write-fail note' }, { 'cf-connecting-ip': '198.51.100.7' })
      expect(response.status).toBe(429)
      expect(quotaCalls.length).toBe(quotaBefore + 1)
      expect(inserted.some(params => params[3] === 'backstop write-fail note')).toBe(false)
    }
    finally {
      recentRowCount = 0
      quotaCacheWriteFails.active = false
    }
  })

  it('refuses bodies over the size limit with 413 before parsing or quota', async () => {
    const quotaBefore = quotaCalls.length
    const response = await post({ message: 'x'.repeat(70 * 1024) }, { 'cf-connecting-ip': '198.51.100.11' })
    expect(response.status).toBe(413)
    expect(quotaCalls.length).toBe(quotaBefore)
    const fullSize = await post({ message: '\u0001'.repeat(4000), context: '\u0001'.repeat(2000) }, { 'cf-connecting-ip': '198.51.100.12' })
    // The largest valid fields, fully JSON escaped, still fit under the limit (and only fail scrubbing or validation rules, not size).
    expect(fullSize.status).not.toBe(413)
  })

  it('throttles API key lookups per IP before checkKey runs', async () => {
    const { checkKey } = await import('../supabase/functions/_backend/utils/supabase.ts')
    const ipHash = await sha256Hex('doc-feedback-ip:198.51.100.20')
    const lookupKey = `https://example.com/rate-limit/doc-feedback/key-lookup?${new URLSearchParams({ ip: ipHash })}`
    cacheStore.set(lookupKey, { count: 240, resetAt: Date.now() + 60_000 })
    const lookupsBefore = vi.mocked(checkKey).mock.calls.length
    const response = await post({ message: 'over lookup limit' }, { 'capgkey': 'capgo_not-a-real-key-000000000', 'cf-connecting-ip': '198.51.100.20' })
    expect(response.status).toBe(429)
    expect(vi.mocked(checkKey).mock.calls.length).toBe(lookupsBefore)
    // Anonymous requests without a key are not counted against the lookup limit.
    const anonymous = await post({ message: 'anonymous under lookup limit' }, { 'cf-connecting-ip': '198.51.100.20' })
    expect(anonymous.status).toBe(200)
  })

  it('does not copy the JSON parser error (which can quote the body) into the error details', async () => {
    const { Hono } = await import('hono/tiny')
    let details = ''
    let moreInfo: Record<string, unknown> = {}
    const wrapper = new Hono()
    wrapper.route('/', app)
    wrapper.onError((err) => {
      const cause = (err as { cause?: { moreInfo?: Record<string, unknown> } }).cause
      moreInfo = cause?.moreInfo ?? {}
      // Mirror how error reporters serialize nested errors (message included).
      details = JSON.stringify({ message: err.message, cause }, (_key, value) => value instanceof Error ? { name: value.name, message: value.message } : value)
      return new Response('error', { status: 400 })
    })
    const response = await wrapper.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.21' },
      body: '{"message":"password=leaky-secret-value',
    })
    expect(response.status).toBe(400)
    expect(details).toContain('invalid_json_parse_body')
    expect(details).not.toContain('leaky-secret-value')
    expect(details).not.toMatch(/SyntaxError|Unexpected|JSON at position|Unterminated/)
    expect(Object.values(moreInfo).some(value => value instanceof Error)).toBe(false)
  })

  it('rejects NUL characters in message or context with a 400 before storage', async () => {
    const before = inserted.length
    for (const body of [{ message: 'nul \u0000 message' }, { message: 'nul context', context: 'ctx \u0000' }]) {
      const response = await post(body, { 'cf-connecting-ip': '198.51.100.9' })
      expect(response.status).toBe(400)
    }
    expect(inserted.length).toBe(before)
    expect(docFeedbackInputSchema.safeParse({ page: '/docs/x', kind: 'bug', message: 'line one\nline two' }).success).toBe(true)
  })

  it('dedupes against a timestamp taken after the lock and never moves last_seen_at back', async () => {
    dedupeHash = await hashDocFeedbackMessage('monotonic note')
    const sqlSeen: string[] = []
    const previous = pgQuery.getMockImplementation()!
    pgQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      sqlSeen.push(sql)
      return previous(sql, params)
    })
    try {
      const response = await post({ message: 'monotonic note' }, { 'cf-connecting-ip': '198.51.100.10' })
      expect(response.status).toBe(200)
    }
    finally {
      pgQuery.mockImplementation(previous)
    }
    const lockIndex = sqlSeen.findIndex(sql => sql.includes('pg_advisory_xact_lock'))
    const selectIndex = sqlSeen.findIndex(sql => sql.includes('SELECT id, repeat_count'))
    const select = selectIndex >= 0 ? sqlSeen[selectIndex] : undefined
    const update = sqlSeen.find(sql => sql.includes('UPDATE public.agent_doc_feedback'))
    expect(lockIndex).toBeGreaterThanOrEqual(0)
    expect(selectIndex).toBeGreaterThan(lockIndex)
    expect(select).toContain('clock_timestamp()')
    expect(update).toContain('GREATEST(last_seen_at, clock_timestamp())')
  })

  it('rejects non docs pages with a 400', async () => {
    const response = await post({ page: '/pricing', message: 'wrong page' }, { 'cf-connecting-ip': '198.51.100.3' })
    expect(response.status).toBe(400)
  })
})
