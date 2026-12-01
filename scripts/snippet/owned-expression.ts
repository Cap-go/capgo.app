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
  // Delta file reads on the files worker hosts (snippet handleFileRead,
  // FILES_READ_HOSTS): answered from the snippet's edge cache.
  'or (http.host in {"api.capgo.app" "plugin.af.capgo.app" "plugin.as.capgo.app" "plugin.eu.capgo.app" "plugin.hk.capgo.app"',
  '"plugin.jp.capgo.app" "plugin.me.capgo.app" "plugin.na.capgo.app" "plugin.oc.capgo.app" "plugin.sa.capgo.app"}',
  'and http.request.method in {"GET" "HEAD"}',
  'and (starts_with(http.request.uri.path, "/files/read/attachments/orgs/")',
  'or starts_with(http.request.uri.path, "/private/files/read/attachments/orgs/"))',
  'and http.request.uri.path contains "/delta/")',
].join(' ')
