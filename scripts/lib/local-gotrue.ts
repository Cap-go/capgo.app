import { swapServiceKey } from '../../cloudflare_workers/gotrue/service_key.ts'

/**
 * The local stand-in for the GoTrue Worker (cloudflare_workers/gotrue): the `GOTRUE`
 * binding of the local api and files Workers points here. Like production, it swaps
 * the service key for a short-lived ES256 token, then forwards to the GoTrue that
 * `bun run db:up -- --auth` starts, where production uses the GoTrue container.
 *
 * Entry: scripts/local-gotrue-worker.ts, started by scripts/local-cloudflare-workers.ts;
 * never deployed. It lives in scripts/, not in cloudflare_workers/gotrue, because a change
 * in that folder redeploys production GoTrue (scripts/deploy-scope.ts).
 */
export const LOCAL_GOTRUE_WORKER = 'capgo_gotrue-local'

export interface LocalGoTrueEnv {
  /** The local GoTrue root, e.g. http://127.0.0.1:54329/auth/v1 (set by the launcher). */
  GOTRUE_LOCAL_URL?: string
  SUPABASE_SERVICE_ROLE_KEY?: string
  /** The running GoTrue's signing key (`bun run db:env`); without it the key is not swapped. */
  GOTRUE_JWT_KEYS?: string
}

export async function forwardToLocalGoTrue(request: Request, env: LocalGoTrueEnv): Promise<Response> {
  const base = env.GOTRUE_LOCAL_URL?.replace(/\/+$/, '')
  if (!base)
    return Response.json({ code: 503, error_code: 'gotrue_unavailable', msg: 'GOTRUE_LOCAL_URL is not set' }, { status: 503 })
  const url = new URL(request.url)
  // The local GoTrue's issuer is its own URL (supabase/local-db.compose.yml).
  const swapped = await swapServiceKey(request, { ...env, GOTRUE_JWT_ISSUER: base })
  // Redirects (email verification) go back to the caller as the container returns them.
  return fetch(new Request(`${base}${url.pathname}${url.search}`, swapped), { redirect: 'manual' })
}
