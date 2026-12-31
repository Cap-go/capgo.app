import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { CUSTOM_DOMAIN_PLUGIN_EXPRESSION, PLUGIN_ROUTING_EXPRESSION, planPluginExpression } from '../scripts/snippet/custom-domains'
import { readWorkerConfigs, WORKERS } from '../scripts/lib/cloudflare-config'
import { OWNED_PLUGIN_EXPRESSION } from '../scripts/snippet/owned-expression'
import { deploySnippets } from '../scripts/snippet/deploy-snippets'

// Evaluate the actual emitted expression using only its documented Rules-language
// subset. Unknown tokens fail closed. This is a local semantic check, not the
// Cloudflare engine or provider-side validation.
function matches(rawExpression: string, request: Request, rawHost = new URL(request.url).hostname, rulePath = new URL(request.url).pathname): boolean {
  // Header-name presence: any(http.request.headers.names[*] == "name").
  const expression = rawExpression.replace(/any\(http\.request\.headers\.names\[\*\] == ("[a-z0-9-]+")\)/g, 'has_header($1)')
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
    'starts_with': 'startsWith',
    'trim_end': 'trimEnd',
    'has_header': 'hasHeader',
  }
  let js = tokens.map((token) => {
    if (token.startsWith('"') || /^[\s(){},]+$/.test(token) || token === 'in' || token === 'wildcard')
      return token
    if (!(token in mapping))
      throw new Error(`Unsupported test expression token: ${token}`)
    return mapping[token]
  }).join('')
  js = js.replace(/path in \{((?:"[^"\\]*"\s*)+)\}/g, '[$1].includes(path)')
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
    hasHeader: (name: string) => request.headers.has(name),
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
    'usecapgo.com', 'plugin.usecapgo.com', 'api.usecapgo.com',
    'workers.dev', 'fake-plugin.example.workers.dev', 'preview.fake-plugin.example.workers.dev',
    'CAPGO.APP', 'CONSOLE.CAPGO.APP', 'PLUGIN.EU.CAPGO.APP',
    'USECAPGO.COM', 'PLUGIN.USECAPGO.COM',
    'capgo.app.', 'console.capgo.app.', 'plugin.eu.capgo.app.',
    'usecapgo.com.', 'plugin.usecapgo.com.',
    'workers.dev.', 'FAKE-PLUGIN.EXAMPLE.WORKERS.DEV.',
  ])('does not add routing for native or direct Worker host %s', (hostname) => {
    for (const path of paths)
      expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, new Request(`https://${hostname}${path}`), hostname)).toBe(false)
  })

  it.concurrent.each([
    '/', '/app', '/dashboard', '/org/custom_domains', '/private/custom_domains', '/triggers/queue',
    '/serving_policy/com.example.fake', '/cache_purge_local', '/__internal__/edge-v4/fake',
    '/filesX', '/private/files/read/attachments/x', '/plugin/files/read', '/auth/v1/token', '/ok', '/latency', '/plugin/ok', '/plugin/latency',
    '/api/stats', '/functions/v1/updates', '/updates_history', '/stats_extra', '/channel_selfish',
    '/updates/', '/stats/', '/channel_self/', '/updates/nested', '/stats/nested',
    '/updates/manifest_size/nested', '/plugin/updates/', '/plugin/stats/nested', '/plugin/channel_self/nested',
    '/plugin/updates/manifest_size/', '/UPDATES',
  ])('does not add routing for unrelated rule-phase path %s', (path) => {
    for (const method of methods)
      expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, new Request(`https://new-api.example.org${path}`, { method }))).toBe(false)
  })

  // A custom hostname's Worker route is the plugin worker, which has no /files:
  // without the snippet every bundle download on a custom domain is a 404.
  it.concurrent.each(['/files', '/files/read/attachments/orgs/o/apps/a/x.js?key=1&device_id=d'])('routes %s on every custom domain, never on Capgo files hosts', (path) => {
    for (const host of ['updates.example.com', 'updater.example.net', 'custom.example.org', 'updater.capgo.com.cn'])
      expect(matches(PLUGIN_ROUTING_EXPRESSION, new Request(`https://${host}${path}`))).toBe(true)
    // plugin.eu.capgo.app is where the snippet sends them: selecting it would loop.
    for (const host of ['plugin.eu.capgo.app', 'api.capgo.app', 'api.capgo.com.cn', 'files.capgo.app'])
      expect(matches(PLUGIN_ROUTING_EXPRESSION, new Request(`https://${host}${path}`))).toBe(false)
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

  it.concurrent('uses hostname boundaries rather than CNAME targets or substring matches', () => {
    for (const host of ['notcapgo.app', 'capgo.app.example.org', 'notusecapgo.com', 'usecapgo.com.example.org', 'workers.dev.example.org'])
      expect(matches(CUSTOM_DOMAIN_PLUGIN_EXPRESSION, new Request(`https://${host}/updates`))).toBe(true)
  })

  it.concurrent('routes direct EU worker calls once, never the snippet forwards to that worker', () => {
    for (const path of paths) {
      expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://plugin.eu.capgo.app${path}`, { method: 'POST' }))).toBe(true)
      expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://plugin.eu.capgo.app${path}`, { method: 'POST', headers: { 'x-capgo-snippet-forward': '1' } }))).toBe(false)
      expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://plugin.na.capgo.app${path}`, { method: 'POST' }))).toBe(false)
    }
    for (const path of ['/files/read/attachments/x', '/latency', '/ok', '/'])
      expect(matches(OWNED_PLUGIN_EXPRESSION, new Request(`https://plugin.eu.capgo.app${path}`))).toBe(false)
  })

  const plan = (live: string) => planPluginExpression(live)

  it.concurrent('sets the whole rule from the repository and removes the customer branch', () => {
    const withoutChina = OWNED_PLUGIN_EXPRESSION.replace(' or (http.host eq "updater.capgo.com.cn")', '')
    const next = plan(`${withoutChina} or ${customerBranch}`)
    expect(next).toEqual({ expression: PLUGIN_ROUTING_EXPRESSION, changed: true, removedCustomer: 1, removedCapgo: [], unparsed: false })
    expect(PLUGIN_ROUTING_EXPRESSION).toBe(`${OWNED_PLUGIN_EXPRESSION} or ${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}`)
    expect(plan(next.expression)).toEqual({ expression: PLUGIN_ROUTING_EXPRESSION, changed: false, removedCustomer: 0, removedCapgo: [], unparsed: false })
  })

  it.concurrent('keeps customer hosts out of the committed expression', () => {
    const source = readFileSync('cloudflare_workers/snippet/index.js', 'utf8')
    const comment = source.slice(source.indexOf('// Expression'), source.indexOf('// Circuit breaker'))
    const hostsOf = (text: string) => [...text.matchAll(/http\.host eq "([^"]+)"/g)].map(match => match[1])
    const ours = (host: string) => host.endsWith('.capgo.app') || host.endsWith('.capgo.com.cn')
    const ownedHosts = hostsOf(OWNED_PLUGIN_EXPRESSION)
    expect(ownedHosts.length).toBeGreaterThan(0)
    expect(hostsOf(comment)).toEqual(ownedHosts)
    for (const host of ownedHosts)
      expect(ours(host)).toBe(true)
    expect(hostsOf(PLUGIN_ROUTING_EXPRESSION).every(ours)).toBe(true)
    expect(plan('(http.host eq "updates.customer.example")').expression).not.toContain('updates.customer.example')
  })

  it.concurrent('routes no customer host from a Worker config', async () => {
    const ours = (host: string) => /(?:^|\.)(?:capgo\.app|capgo\.com\.cn)$/.test(host)
    const modes = (await Promise.all(WORKERS.map(async worker => Object.values(await readWorkerConfigs(worker))))).flat()
    const hosts = modes.flatMap(config => config.routes ?? [])
      .map(route => (typeof route === 'string' ? route : route.pattern).split('/')[0].replace(/^\*\.?/, ''))
    expect(hosts.length).toBeGreaterThan(0)
    // Customer domains are created in the console; their route is not committed.
    expect(hosts.filter(host => !ours(host))).toEqual([])
  })

  it.concurrent('is idempotent and still routes former customer branches on plugin paths', () => {
    const next = plan(baseline)
    expect(next.changed).toBe(true)
    expect(plan(next.expression).changed).toBe(false)
    expect(plan(`((${next.expression}))`).changed).toBe(false)
    for (const host of ['plugin.capgo.app', 'legacy.example.net', 'api.capgo.app', 'console.capgo.app']) {
      for (const path of paths) {
        const request = new Request(`https://${host}${path}`)
        expect(matches(next.expression, request)).toBe(matches(baseline, request) || !host.endsWith('capgo.app'))
      }
    }
    expect(matches(OWNED_PLUGIN_EXPRESSION, new Request('https://plugin.usecapgo.com/updates'))).toBe(false)
    expect(matches(PLUGIN_ROUTING_EXPRESSION, new Request('https://plugin.usecapgo.com/updates'))).toBe(false)
    expect(matches(PLUGIN_ROUTING_EXPRESSION, new Request('https://usecapgo.com/updates'))).toBe(false)
    // Other paths on a customer host go to its Worker route without the snippet.
    expect(matches(next.expression, new Request('https://legacy.example.net/dashboard'))).toBe(false)
  })

  it.concurrent.each([' or ', '||', ')or('])('recognizes an installed rule after formatting with separator %s', (separator) => {
    const formatted = CUSTOM_DOMAIN_PLUGIN_EXPRESSION.replace(' and ', '\n\tand\n').replaceAll(', ', ',\t')
    const expression = separator === ')or('
      ? `(${OWNED_PLUGIN_EXPRESSION})or${formatted}`
      : `(${OWNED_PLUGIN_EXPRESSION})${separator}${formatted}`
    expect(plan(expression).changed).toBe(false)
  })

  it.concurrent('preserves quoted whitespace when comparing predicates', () => {
    const different = CUSTOM_DOMAIN_PLUGIN_EXPRESSION.replace('"/updates"', '"/updates "')
    expect(plan(`${OWNED_PLUGIN_EXPRESSION} or ${different}`).changed).toBe(true)
  })

  it.concurrent('adds missing owned branches without duplicating a reformatted predicate', () => {
    const formatted = CUSTOM_DOMAIN_PLUGIN_EXPRESSION.replace(' and ', '\n and\n')
    expect(plan(`${OWNED_PLUGIN_EXPRESSION} or ${formatted}`).changed).toBe(false)
    const missingOwned = plan(formatted)
    expect(missingOwned).toEqual({ expression: PLUGIN_ROUTING_EXPRESSION, changed: true, removedCustomer: 0, removedCapgo: [], unparsed: false })
  })

  it.concurrent('logs removed Capgo branches in full and only counts customer branches', () => {
    const capgo = '(http.request.full_uri wildcard "*api.capgo.app/updates/*")'
    const mixed = '(http.host eq "plugin.capgo.app" and http.host ne "updates.customer.example")'
    const next = plan(`${PLUGIN_ROUTING_EXPRESSION} or ${capgo} or ${mixed} or ${customerBranch} or http.host in {"plugin.capgo.app" r#"x"#}`)
    expect(next.changed).toBe(true)
    expect(next.removedCapgo).toEqual([capgo.slice(1, -1)])
    expect(next.removedCustomer).toBe(3)
  })

  it.concurrent.each([
    'http.host eq "updates.capgo.app.customer.example"',
    'http.host eq "updates-capgo.app"',
    'http.host eq "mycapgo.app"',
    'http.request.full_uri wildcard "*api.capgo.app/updates.customer.example*"',
    'http.request.full_uri wildcard "*customer.example/api.capgo.app/*"',
    'http.host eq "capgo.app@customer.example"',
  ])('only counts a removed branch whose host merely contains a Capgo name: %s', (branch) => {
    const next = plan(`${PLUGIN_ROUTING_EXPRESSION} or ${branch}`)
    expect(next.removedCapgo).toEqual([])
    expect(next.removedCustomer).toBe(1)
  })

  it.concurrent.each([
    'http.host eq "plugin.preprod.capgo.app"',
    'http.host eq "api.capgo.com.cn"',
    'http.request.full_uri wildcard "*api.capgo.app/plugin/updates*"',
    'http.host eq "plugin.usecapgo.com"',
    'http.request.full_uri wildcard "https://*.usecapgo.com/channel_self"',
  ])('logs a removed branch that only names Capgo hosts: %s', (branch) => {
    expect(plan(`${PLUGIN_ROUTING_EXPRESSION} or ${branch}`).removedCapgo).toEqual([branch])
  })

  it.concurrent.each([
    `not ${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}`,
    `${CUSTOM_DOMAIN_PLUGIN_EXPRESSION} and http.request.method eq "POST"`,
    `http.request.uri.path eq ${JSON.stringify(CUSTOM_DOMAIN_PLUGIN_EXPRESSION)}`,
    `http.request.uri.path eq r#"${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}"#`,
    `http.request.uri.path eq "left || right" and ${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}`,
    `not (${CUSTOM_DOMAIN_PLUGIN_EXPRESSION} || http.host eq "example.org")`,
  ])('does not confuse conditional, negated or quoted occurrences with coverage', (expression) => {
    expect(plan(`${OWNED_PLUGIN_EXPRESSION} or ${expression}`).changed).toBe(true)
  })

  it.concurrent.each(['(', ')', 'http.host eq "unterminated'])('replaces a malformed live expression %s without reading it', (expression) => {
    expect(plan(expression)).toEqual({ expression: PLUGIN_ROUTING_EXPRESSION, changed: true, removedCustomer: 0, removedCapgo: [], unparsed: true })
  })

  it.concurrent('replaces an empty or oversized live expression and stays within the provider limit', () => {
    expect(PLUGIN_ROUTING_EXPRESSION.length).toBeLessThanOrEqual(4096)
    expect(plan('').changed).toBe(true)
    const oversized = plan(`http.host eq "${'a'.repeat(4100)}.example.net"`)
    expect(oversized.expression).toBe(PLUGIN_ROUTING_EXPRESSION)
    expect(oversized.removedCustomer).toBe(1)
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
    expect(rules[0].expression).toBe(PLUGIN_ROUTING_EXPRESSION)
    expect(logs).toContain('Plugin routing: removing 1 customer hostname branch(es); custom domains are routed by the custom-domain predicate')
    expect(logs.join('\n')).not.toContain('legacy.example.net')
    expect(logs.join('\n')).not.toContain(baseline)
  })

  it.concurrent('routes China hosts (updater.capgo.com.cn and api.capgo.com.cn) on plugin paths without catching non-plugin API paths on api.capgo.com.cn', () => {
    for (const path of paths) {
      expect(matches(PLUGIN_ROUTING_EXPRESSION, new Request(`https://updater.capgo.com.cn${path}`, { method: 'POST' }))).toBe(true)
      expect(matches(PLUGIN_ROUTING_EXPRESSION, new Request(`https://api.capgo.com.cn${path}`, { method: 'POST' }))).toBe(true)
    }
    for (const path of ['/private/console/query', '/files/read/attachments/x', '/bundle', '/ok', '/'])
      expect(matches(PLUGIN_ROUTING_EXPRESSION, new Request(`https://api.capgo.com.cn${path}`))).toBe(false)
  })

  it.concurrent('release entrypoint has no production database inventory dependency', () => {
    const source = readFileSync('scripts/snippet/run-deployment.ts', 'utf8')
    expect(source).not.toMatch(/SUPABASE|customDomains|loadProductionCustomDomains/)
  })
})
