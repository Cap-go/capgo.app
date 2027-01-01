export function isCliLoginPath(path: string): boolean {
  return path.replace(/\/+$/, '') === '/login-cli'
}

/** MCP OAuth consent page: an agent-initiated login that must not detour into onboarding. */
export function isMcpAuthorizePath(path: string): boolean {
  return path.replace(/\/+$/, '') === '/oauth/authorize'
}

/** auth.md agent claim page: also agent-initiated, so it must not detour into onboarding either. */
export function isAgentClaimPath(path: string): boolean {
  return path.replace(/\/+$/, '') === '/agent/claim'
}
