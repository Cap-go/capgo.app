import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { CUSTOM_DOMAIN_PLUGIN_EXPRESSION, reconcilePluginExpression } from '../scripts/snippet/custom-domains'
import { OWNED_PLUGIN_EXPRESSION } from '../scripts/snippet/owned-expression'
import { deploySnippets } from '../scripts/snippet/deploy-snippets'

// Evaluate the actual emitted expression using only its documented Rules-language
// subset. Unknown tokens fail closed. This is a local semantic check, not the
// Cloudflare engine or provider-side validation.
function matches(expression: string, request: Request, rawHost = new URL(request.url).hostname, rulePath = new URL(request.url).pathname): boolean {
  const tokens = expression.match(/"(?:[^"\\]|\\.)*"|[a-z_][a-z0-9_.]*|[(){},]|\s+/gi) ?? []
  expect(tokens.join('')).toBe(expression)
  const mapping: Record<string, string> = {
    'http.host': 'host',
    'http.request.uri.path': 'path',
    'http.request.method': 'method',
    'http.request.full_uri': 'uri',
    'eq': '===',
    'ne': '!==',
    'and': '&&',
    'or': '||',
    'not': '!',
    'lower': 'lower',
    'ends_with': 'endsWith',
    'trim_end': 'trimEnd',
    'starts_with': 'startsWith',
  }
  let js = tokens.map((token) => {
    if (token.startsWith('"') || /^[\s(){},]+$/.test(token) || token === 'in' || token === 'wildcard' || token === 'contains')
      return token
    if (!(token in mapping))
      throw new Error(`Unsupported test expression token: ${token}`)
    return mapping[token]
  }).join('')
  js = js.replace(/(path|host|method) in \{((?:"[^"\\]*"\s*)+)\}/g, '[$2].includes($1)')
  js = js.replace(/path contains ("[^"]*")/g, 'path.includes($1)')
  js = js.replace(/uri wildcard ("[^"]*")/g, 'wildcard(uri, $1)')
  // Rules inline sets separate strings with whitespace, unlike JS arrays.
  js = js.replace(/"\s+"/g, '","')
  return runInNewContext(js, {
    host: rawHost,
    uri: request.url,
    path: rulePath,
    method: request.method,
    lower: (value: string) => value.toLowerCase(),
    trimEnd: (value: string, bytes: string) => {
      expect(bytes).toBe('.')
      return value.replace(/\.+$/, '')
    },
    wildcard: (value: string, pattern: string) => {
      const escaped = pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
      return new RegExp(`^${escaped}$`, 'i').test(value)
    },
    endsWith: (value: string, suffix: string) => value.endsWith(suffix),
    startsWith: (value: string, prefix: string) => value.startsWith(prefix),
  }) === true
}

const customerBranch = '(http.host eq "legacy.example.net")'
const paths = [
  '/updates', '/stats', '/channel_self', '/updates/manifest_size',
  '/plugin/updates', '/plugin/stats', '/plugin/channel_self', '/plugin/updates/manifest_size',
]
const methods = ['POST', 'GET', 'PUT', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH']
// Owned branches come from the repository. The extra hostname stands in for a
// customer alternative that exists only on the live rule.
const baseline = `${OWNED_PLUGIN_EXPRESSION} or ${customerBranch}`

describe('stable custom-domain snippet routing', () => {
  it.concurrent.each(paths)('routes every method for exact plugin path %s, including query strings', (path) => {
    for (const method of methods) {
      const request = new Request(`https://new-api.example.org${path}?app_id=com.example.fake`, { method })
      expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, request)).toBe(true)
    }
  })

  it.concurrent.each([
    'capgo.app', 'console.capgo.app', 'api.capgo.app', 'plugin.capgo.app',
    'plugin.eu.capgo.app', 'plugin.na.capgo.app', 'plugin.as.capgo.app', 'plugin.sa.capgo.app',
    'plugin.oc.capgo.app', 'plugin.af.capgo.app', 'plugin.me.capgo.app', 'plugin.hk.capgo.app',
    'plugin.jp.capgo.app', 'api.internal.capgo.app', 'files.capgo.app', 'plugin.dev.capgo.app',
    'workers.dev', 'fake-plugin.example.workers.dev', 'preview.fake-plugin.example.workers.dev',
    'CAPGO.APP', 'CONSOLE.CAPGO.APP', 'PLUGIN.EU.CAPGO.APP',
    'capgo.app.', 'console.capgo.app.', 'plugin.eu.capgo.app.',
    'workers.dev.', 'FAKE-PLUGIN.EXAMPLE.WORKERS.DEV.',
  ])('does not add routing for native or direct Worker host %s', (hostname) => {
    for (const path of paths)
      expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, new Request(`https://${hostname}${path}`), hostname)).toBe(false)
  })

  it.concurrent.each([
    '/', '/app', '/dashboard', '/org/custom_domains', '/private/custom_domains', '/triggers/queue',
    '/serving_policy/com.example.fake', '/cache_purge_local', '/__internal__/edge-v4/fake',
    '/files/read', '/auth/v1/token', '/ok', '/latency', '/plugin/ok', '/plugin/latency',
    '/api/stats', '/functions/v1/updates', '/updates_history', '/stats_extra', '/channel_selfish',
    '/updates/', '/stats/', '/channel_self/', '/updates/nested', '/stats/nested',
    '/updates/manifest_size/nested', '/plugin/updates/', '/plugin/stats/nested', '/plugin/channel_self/nested',
    '/plugin/updates/manifest_size/', '/UPDATES',
  ])('does not add routing for unrelated rule-phase path %s', (path) => {
    for (const method of methods)
      expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, new Request(`https://new-api.example.org${path}`, { method }))).toBe(false)
  })

  it.concurrent.each([
    { normalization: 'enabled', rulePath: '/updates', expected: true },
    { normalization: 'disabled', rulePath: '/%75pdates', expected: false },
  ])('evaluates the supplied rule-phase path with incoming normalization $normalization', ({ rulePath, expected }) => {
    const request = new Request('https://new-api.example.org/%75pdates')
    expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, request, undefined, rulePath)).toBe(expected)
  })

  it.concurrent('evaluates the path after URL Rewrite Rules rather than the original request path', () => {
    expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, new Request('https://new-api.example.org/customer-updates'), undefined, '/updates')).toBe(true)
    expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, new Request('https://new-api.example.org/updates'), undefined, '/health')).toBe(false)
  })

  it.concurrent('routes delta file reads of the files worker hosts only', () => {
    const delta = '/files/read/attachments/orgs/11111111-2222-4333-8444-555555555555/apps/com.example.files/delta/abc_main.js'
    for (const host of ['plugin.eu.capgo.app', 'plugin.jp.capgo.app', 'api.capgo.app']) {
      for (const method of ['GET', 'HEAD'])
        expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://${host}${delta}?device_id=x`, { method }))).toBe(true)
      expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://${host}/private${delta}`))).toBe(true)
      expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://${host}${delta}`, { method: 'PUT' }))).toBe(false)
      expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://${host}/files/read/attachments/orgs/o/apps/a/1.0.0.zip`))).toBe(false)
      expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://${host}/files/upload/attachments/orgs/o/apps/a/delta/x`))).toBe(false)
    }
    // The files worker custom domain, preprod and dev keep their worker only.
    for (const host of ['files.capgo.app', 'plugin.preprod.capgo.app', 'plugin.dev.capgo.app', 'api.preprod.capgo.app'])
      expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://${host}${delta}`))).toBe(false)
  })

  it.concurrent('uses hostname boundaries rather than CNAME targets or substring matches', () => {
    for (const host of ['notcapgo.app', 'capgo.app.example.org', 'workers.dev.example.org'])
      expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, new Request(`https://${host}/updates`))).toBe(true)
  })

  it.concurrent('sets the owned expression from the repository and keeps the customer branch', () => {
    const withoutChina = OWNED_PLUGIN_EXPRESSION.replace(' or (http.host eq "updater.capgo.com.cn")', '')
    const live = `${withoutChina} or ${customerBranch}`
    const next = reconcilePluginExpression(live)
    expect(next).toEqual({
      expression: `${OWNED_PLUGIN_EXPRESSION} or ${customerBranch} or ${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}`,
      changed: true,
    })
    expect(reconcilePluginExpression(next.expression)).toEqual({ expression: next.expression, changed: false })
  })

  it.concurrent('keeps customer hosts out of the committed expression', () => {
    const source = readFileSync('cloudflare_workers/snippet/index.js', 'utf8')
    const comment = source.slice(source.indexOf('// Expression'), source.indexOf('// Circuit breaker'))
    const hostsOf = (text: string) => [...text.matchAll(/http\.host eq "([^"]+)"/g)].map(match => match[1])
    const ours = (host: string) => host.endsWith('.capgo.app') || host.endsWith('.usecapgo.com') || host.endsWith('.capgo.com.cn')
    const ownedHosts = hostsOf(OWNED_PLUGIN_EXPRESSION)
    expect(ownedHosts.length).toBeGreaterThan(0)
    expect(hostsOf(comment)).toEqual(ownedHosts)
    for (const host of ownedHosts)
      expect(ours(host)).toBe(true)
    const live = '(http.host eq "updates.customer.example")'
    const next = reconcilePluginExpression(live)
    expect(next.expression.startsWith(`${OWNED_PLUGIN_EXPRESSION} or ${live}`)).toBe(true)
    expect(OWNED_PLUGIN_EXPRESSION).not.toContain('updates.customer.example')
    expect(comment).not.toContain('updates.customer.example')
  })

  it.concurrent('retains the customer branch and is idempotent', () => {
    const next = reconcilePluginExpression(baseline)
    expect(next).toEqual({ expression: `${baseline} or ${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}`, changed: true })
    expect(reconcilePluginExpression(next.expression)).toEqual({ expression: next.expression, changed: false })
    expect(reconcilePluginExpression(`((${next.expression}))`).changed).toBe(false)
    for (const host of ['plugin.capgo.app', 'plugin.usecapgo.com', 'legacy.example.net', 'api.capgo.app', 'console.capgo.app']) {
      for (const path of [...paths, '/dashboard']) {
        const request = new Request(`https://${host}${path}`)
        expect(matches(next.expression, request)).toBe(matches(baseline, request))
      }
    }
  })

  it.concurrent.each([' or ', '||', ')or('])('recognizes an installed predicate after formatting with separator %s', (separator) => {
    const formatted = CUSTOM_DOMAIN_PLUGIN_EXPRESSION.replace(' and ', '\n\tand\n').replaceAll(', ', ',\t')
    const expression = separator === ')or('
      ? `(${baseline})or${formatted}`
      : `(${baseline})${separator}${formatted}`
    expect(reconcilePluginExpression(expression)).toEqual({ expression, changed: false })
  })

  it.concurrent('preserves quoted whitespace when comparing predicates', () => {
    const different = CUSTOM_DOMAIN_PLUGIN_EXPRESSION.replace('"/updates"', '"/updates "')
    expect(reconcilePluginExpression(different).changed).toBe(true)
  })

  it.concurrent('does not duplicate a reformatted predicate', () => {
    const formatted = CUSTOM_DOMAIN_PLUGIN_EXPRESSION.replace(' and ', '\n and\n')
    const expression = `${baseline} or ${formatted}`
    expect(reconcilePluginExpression(expression)).toEqual({ expression, changed: false })
    const missingOwned = reconcilePluginExpression(formatted)
    expect(missingOwned.changed).toBe(true)
    expect(missingOwned.expression.startsWith(`${OWNED_PLUGIN_EXPRESSION} or `)).toBe(true)
    expect(missingOwned.expression.endsWith(CUSTOM_DOMAIN_PLUGIN_EXPRESSION)).toBe(true)
    expect(missingOwned.expression.split(CUSTOM_DOMAIN_PLUGIN_EXPRESSION)).toHaveLength(2)
    expect(reconcilePluginExpression(missingOwned.expression).changed).toBe(false)
  })

  it.concurrent.each([
    `not ${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}`,
    `${CUSTOM_DOMAIN_PLUGIN_EXPRESSION} and http.request.method eq "POST"`,
    `http.request.uri.path eq ${JSON.stringify(CUSTOM_DOMAIN_PLUGIN_EXPRESSION)}`,
    `http.request.uri.path eq r#"${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}"#`,
    `http.request.uri.path eq "left || right" and ${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}`,
    `not (${CUSTOM_DOMAIN_PLUGIN_EXPRESSION} || http.host eq "example.org")`,
  ])('does not confuse conditional, negated or quoted occurrences with coverage', (expression) => {
    expect(reconcilePluginExpression(expression).changed).toBe(true)
  })

  it.concurrent.each(['', '(', ')', 'http.host eq "unterminated'])('fails closed on malformed live expression %s', (expression) => {
    expect(() => reconcilePluginExpression(expression)).toThrow('Cannot safely parse')
  })

  it.concurrent('enforces the provider expression limit, including on subsequent releases', () => {
    const host = (count: number) => `http.host eq "${'a'.repeat(count)}.example.net"`
    const room = 4096 - reconcilePluginExpression(host(1)).expression.length
    expect(room).toBeGreaterThan(0)
    const atLimit = reconcilePluginExpression(host(1 + room))
    expect(atLimit.expression).toHaveLength(4096)
    expect(atLimit.changed).toBe(true)
    expect(reconcilePluginExpression(atLimit.expression)).toEqual({ expression: atLimit.expression, changed: false })
    expect(() => reconcilePluginExpression(host(1 + room + 1))).toThrow('4096-character')
    expect(() => reconcilePluginExpression(host(1 + room + 1))).toThrow('planned=4097')
    expect(() => reconcilePluginExpression(`${atLimit.expression} `)).toThrow('4096-character')
  })

  it.concurrent('routes future and manual hostnames with one release write and no lifecycle rule writes', async () => {
    const code = 'export default {}\n'
    const definitions = [{ name: 'plugin_load_balancer', code }, { name: 'other', code }]
    let rules = [
      { snippet_name: 'plugin_load_balancer', expression: baseline, enabled: true, description: 'Existing plugin branches' },
      { snippet_name: 'other', expression: 'http.host eq "manual.example.org"', enabled: false, description: 'Manual rule' },
    ]
    const other = structuredClone(rules[1])
    const writes: string[] = []
    const logs: string[] = []
    const fetcher = async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname.split('/snippets')[1]
      const ok = (result: unknown) => Response.json({ success: true, result })
      if (init?.method === 'PUT') {
        writes.push(path)
        expect(path).toBe('/snippet_rules')
        rules = JSON.parse(String(init.body)).rules
      }
      if (path === '') return ok(definitions.map(s => ({ snippet_name: s.name })))
      if (path === '/snippet_rules') return ok(rules)
      if (path.endsWith('/content')) {
        const form = new FormData()
        form.append('files', new File([code], 'snippet.js'))
        return new Response(form)
      }
      throw new Error('Unexpected provider call')
    }
    const run = () => deploySnippets({ token: 'fake-token', snippets: definitions, apply: true, fetcher, log: message => logs.push(message) })
    await run()
    expect(writes).toEqual(['/snippet_rules'])
    expect(rules[1]).toEqual(other)
    // These hosts were never supplied to the deployer or stored in a DB inventory.
    for (const host of ['new-api.example.org', 'manual-api.example.net', 'next-api.example.com']) {
      for (const path of paths)
        expect(matches(rules[0].expression, new Request(`https://${host}${path}`))).toBe(true)
    }
    await run()
    expect(writes).toEqual(['/snippet_rules'])
    expect(logs.join('\n')).not.toContain('legacy.example.net')
    expect(logs.join('\n')).not.toContain(baseline)
  })

  it.concurrent('release entrypoint has no production database inventory dependency', () => {
    const source = readFileSync('scripts/snippet/run-deployment.ts', 'utf8')
    expect(source).not.toMatch(/SUPABASE|customDomains|loadProductionCustomDomains/)
  })
})
