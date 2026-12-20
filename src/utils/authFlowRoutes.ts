// Pages where the user is signing in or authorizing a tool (CLI login, MCP OAuth
// consent, agent claim, API key connect). Nothing else may pop up on top of them:
// no trial offer, no "new console version" dialog, no profile or onboarding prompt.
// Those prompts wait until the user is back on a normal console page.
const AUTH_FLOW_PATHS = [
  '/login',
  '/login-cli',
  '/register',
  '/forgot_password',
  '/resend_email',
  '/confirm-signup',
  '/sso-callback',
  '/delete_account',
  '/accountDisabled',
  '/invitation',
  '/oauth/authorize',
  '/agent/claim',
  '/connect',
  '/mcp',
]

function normalizePath(path: string) {
  let end = path.length
  while (end > 1 && path[end - 1] === '/')
    end--
  return path.slice(0, end)
}

// Vue Router matches paths case-insensitively, so /CONNECT renders /connect.
const AUTH_FLOW_PATHS_LOWER = AUTH_FLOW_PATHS.map(prefix => prefix.toLowerCase())

export function isAuthFlowPath(path: string): boolean {
  const normalized = normalizePath(path).toLowerCase()
  return AUTH_FLOW_PATHS_LOWER.some(prefix => normalized === prefix || normalized.startsWith(`${prefix}/`))
}
