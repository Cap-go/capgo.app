/**
 * The local stand-in for the GoTrue Worker (cloudflare_workers/gotrue): the `GOTRUE`
 * binding of the local api and files Workers points here, and it forwards to the GoTrue
 * that `bun run db:up -- --auth` starts, where production uses the GoTrue container.
 *
 * No service-key swap: the local service key is an HS256 JWT that the local GoTrue accepts
 * (GOTRUE_JWT_VALID_METHODS in supabase/local-db.compose.yml). The swap stays unit-tested.
 *
 * Entry: scripts/local-gotrue-worker.ts, started by scripts/local-cloudflare-workers.ts;
 * never deployed. It lives in scripts/, not in cloudflare_workers/gotrue, because a change
 * in that folder redeploys production GoTrue (scripts/deploy-scope.ts).
 */
export const LOCAL_GOTRUE_WORKER = 'capgo_gotrue-local'

export interface LocalGoTrueEnv {
  /** The local GoTrue root, e.g. http://127.0.0.1:54329/auth/v1 (set by the launcher). */
  GOTRUE_LOCAL_URL?: string
}

export async function forwardToLocalGoTrue(request: Request, env: LocalGoTrueEnv): Promise<Response> {
  const base = env.GOTRUE_LOCAL_URL?.replace(/\/+$/, '')
  if (!base)
    return Response.json({ code: 503, error_code: 'gotrue_unavailable', msg: 'GOTRUE_LOCAL_URL is not set' }, { status: 503 })
  const url = new URL(request.url)
  // Redirects (email verification) go back to the caller as the container returns them.
  return fetch(new Request(`${base}${url.pathname}${url.search}`, request), { redirect: 'manual' })
}
