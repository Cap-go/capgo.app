// Bindings and secrets only the Worker uses; GoTrue never sees them.
const WORKER_ONLY_ENV = new Set([
  'GOTRUE',
  'SUPABASE_SERVICE_ROLE_KEY',
  // Translated into GOTRUE_EXTERNAL_GITHUB_* below so both Supabase CLI and GoTrue names work.
  'SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID',
  'SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET',
])

// Go's strconv.ParseBool accepts 0/f/false and 1/t/true (case-insensitive for named forms).
const GOTRUE_FALSE_VALUES = new Set(['0', 'f', 'false'])
const GOTRUE_TRUE_VALUES = new Set(['1', 't', 'true'])

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed)
        return trimmed
    }
  }
  return ''
}

function normalizeGitHubOAuthEnv(env: Record<string, unknown>, containerEnv: Record<string, string>) {
  const clientId = firstNonEmptyString(
    env.GOTRUE_EXTERNAL_GITHUB_CLIENT_ID,
    env.SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID,
  )
  const secret = firstNonEmptyString(
    env.GOTRUE_EXTERNAL_GITHUB_SECRET,
    env.SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET,
  )
  const explicitEnabled = firstNonEmptyString(env.GOTRUE_EXTERNAL_GITHUB_ENABLED).toLowerCase()

  if (GOTRUE_FALSE_VALUES.has(explicitEnabled)) {
    containerEnv.GOTRUE_EXTERNAL_GITHUB_ENABLED = 'false'
    return
  }

  if (clientId && secret) {
    containerEnv.GOTRUE_EXTERNAL_GITHUB_ENABLED = 'true'
    containerEnv.GOTRUE_EXTERNAL_GITHUB_CLIENT_ID = clientId
    containerEnv.GOTRUE_EXTERNAL_GITHUB_SECRET = secret
    const apiExternalUrl = firstNonEmptyString(env.API_EXTERNAL_URL)
    const redirectUri = firstNonEmptyString(env.GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI)
      || (apiExternalUrl ? `${apiExternalUrl.replace(/\/+$/, '')}/callback` : '')
    if (redirectUri)
      containerEnv.GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI = redirectUri
    return
  }

  // Never boot GoTrue with GitHub enabled when credentials are missing, or GoTrue aborts startup.
  if (GOTRUE_TRUE_VALUES.has(explicitEnabled))
    containerEnv.GOTRUE_EXTERNAL_GITHUB_ENABLED = 'false'
  if (!clientId)
    delete containerEnv.GOTRUE_EXTERNAL_GITHUB_CLIENT_ID
  if (!secret)
    delete containerEnv.GOTRUE_EXTERNAL_GITHUB_SECRET
}

// Every other string var and secret of this Worker is GoTrue configuration (vars in
// cloudflare.config.ts, secrets from internal/cloudflare_gotrue_auth/.env.prod).
export function goTrueStringEnv(env: Record<string, unknown>): Record<string, string> {
  const containerEnv = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => {
      return !WORKER_ONLY_ENV.has(entry[0]) && typeof entry[1] === 'string'
    }),
  )
  normalizeGitHubOAuthEnv(env, containerEnv)
  return containerEnv
}
