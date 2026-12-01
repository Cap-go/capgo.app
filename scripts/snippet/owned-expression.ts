// Capgo-owned hosts for the plugin_load_balancer snippet rule.
// CI writes this expression. Customer custom domains are not listed here:
// they stay on the live Cloudflare rule and are written back from that read.
export const OWNED_PLUGIN_EXPRESSION = [
  '(http.host eq "plugin.usecapgo.com")',
  'or (http.host eq "plugin.capgo.app")',
  'or (http.host eq "updater.capgo.com.cn")',
  'or (http.request.full_uri wildcard "*api.capgo.app/updates*")',
  'or (http.request.full_uri wildcard "*api.capgo.app/plugin/*")',
  'or (http.request.full_uri wildcard "*api.capgo.app/stats")',
  'or (http.request.full_uri wildcard "*api.capgo.app/channel_self")',
].join(' ')
