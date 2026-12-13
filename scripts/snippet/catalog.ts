// Owned plugin routing is scripts/snippet/owned-expression.ts. Customer hostname
// alternatives stay on the live Cloudflare rule and are never committed.
// Other snippets may declare `rule` here; deploy sets that rule's name and expression.
export const SNIPPET_ZONE_ID = '7fe39404d772c5a0b4444f5a0475a586'
export const MAX_SNIPPET_BYTES = 32 * 1024
export const MAX_RULE_EXPRESSION_LENGTH = 4096

export const PLUGIN_SNIPPET_EXTRA_SOURCES = [
  'supabase/functions/_backend/plugin_runtime/utils/servingRegionIngress.ts',
  'supabase/functions/_backend/plugin_runtime/utils/servingRegions.ts',
  'supabase/functions/_backend/plugin_runtime/utils/servingRegionRollout.js',
] as const

export interface SnippetRule {
  name: string
  expression: string
}

export const SNIPPETS: readonly { name: string, source: string, rule?: SnippetRule }[] = [
  { name: 'plugin_load_balancer', source: 'cloudflare_workers/snippet/index.js' },
  {
    name: 'legacy_cli_manifest_warning',
    source: 'cloudflare_workers/legacy_cli_manifest_warning/index.js',
    rule: {
      name: 'sb.capgo.app: legacy CLI calls, PostgREST closed to the public, and Auth relayed to our GoTrue',
      expression: [
        // Every PostgREST call: old CLIs go to /private/legacy_cli/rest, the secret key
        // passes, anything else gets a 403.
        '(http.host eq "sb.capgo.app" and starts_with(http.request.uri.path, "/rest/v1/"))',
        'or (http.host eq "sb.capgo.app" and (http.request.uri.path eq "/functions/v1/bundle"',
        'or starts_with(http.request.uri.path, "/functions/v1/files/")',
        'or starts_with(http.request.uri.path, "/functions/v1/private/")))',
        'or (http.host eq "sb.capgo.app" and starts_with(http.request.uri.path, "/auth/v1/"))',
      ].join(' '),
    },
  },
  { name: 'inbox_message', source: 'cloudflare_workers/inbox_message/index.js' },
  {
    name: 'files_edge_cache',
    source: 'cloudflare_workers/files_edge_cache/index.js',
    rule: {
      name: 'Files edge cache: device bundle file reads on Capgo files hosts',
      // plugin.capgo.app stays on plugin_load_balancer; custom domains keep the worker path.
      expression: [
        '(http.request.method eq "GET"',
        'and (starts_with(http.request.uri.path, "/files/read/attachments/") or starts_with(http.request.uri.path, "/private/files/read/attachments/"))',
        'and http.host in {"files.capgo.app" "api.capgo.app" "plugin.eu.capgo.app" "plugin.na.capgo.app" "plugin.sa.capgo.app" "plugin.af.capgo.app" "plugin.as.capgo.app" "plugin.oc.capgo.app" "plugin.hk.capgo.app" "plugin.jp.capgo.app" "plugin.me.capgo.app"})',
      ].join(' '),
    },
  },
]

export interface BuiltSnippet {
  name: string
  code: string
  rule?: SnippetRule
}

export function validateSnippets(snippets: readonly BuiltSnippet[]): void {
  if (!snippets.length || new Set(snippets.map(snippet => snippet.name)).size !== snippets.length)
    throw new Error('Snippet catalog must be nonempty with unique names')
  for (const { name, code, rule } of snippets) {
    if (!/^[a-z0-9_]+$/.test(name))
      throw new Error('Invalid snippet name')
    const bytes = new TextEncoder().encode(code).length
    if (!bytes || bytes > MAX_SNIPPET_BYTES)
      throw new Error(`Snippet ${name} must contain 1–${MAX_SNIPPET_BYTES} bytes (got ${bytes})`)
    if (rule && name === 'plugin_load_balancer')
      throw new Error('plugin_load_balancer routing comes from custom domains, not from the catalog')
    if (rule && (!rule.name.trim() || !rule.expression.trim() || rule.expression.length > MAX_RULE_EXPRESSION_LENGTH))
      throw new Error(`Snippet ${name} rule needs a name and a 1–${MAX_RULE_EXPRESSION_LENGTH} character expression`)
  }
}
