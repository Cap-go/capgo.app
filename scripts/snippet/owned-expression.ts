// Capgo-owned hosts for the plugin_load_balancer snippet rule.
// CI writes this expression, followed by the custom-domain predicate. Customer
// custom domains are never listed here: they are managed in the console and the
// predicate routes them.
export const OWNED_PLUGIN_EXPRESSION = [
  '(http.host eq "plugin.usecapgo.com")',
  'or (http.host eq "plugin.capgo.app")',
  'or (http.host eq "updater.capgo.com.cn")',
  'or (http.request.full_uri wildcard "*api.capgo.app/updates*")',
  'or (http.request.full_uri wildcard "*api.capgo.app/plugin/*")',
  'or (http.request.full_uri wildcard "*api.capgo.app/stats")',
  'or (http.request.full_uri wildcard "*api.capgo.app/channel_self")',
  // Direct calls to the EU worker host (one large customer). The snippet's own
  // forwards to that worker carry x-capgo-snippet-forward and skip the rule.
  'or (http.host eq "plugin.eu.capgo.app"',
  'and http.request.uri.path in {"/updates" "/stats" "/channel_self" "/updates/manifest_size"',
  '"/plugin/updates" "/plugin/stats" "/plugin/channel_self" "/plugin/updates/manifest_size"}',
  'and not any(http.request.headers.names[*] == "x-capgo-snippet-forward"))',
].join(' ')
