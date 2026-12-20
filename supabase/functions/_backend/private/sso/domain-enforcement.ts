import type { Context } from 'hono'
import type { PgQueryClient } from '../../utils/pg.ts'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import { cloudlog } from '../../utils/logging.ts'
import { waitAuthPgRetryJitter } from '../../utils/pg_auth_retry.ts'
import { isFreshPgClientRetryError } from '../../utils/pg_errors.ts'
import { withRlsContext } from '../../utils/pg_rls.ts'
import { getSsoEnforcementByDomain } from '../auth_queries.generated.ts'

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error), { cause: error })
}

// supabase-js style result with a single fresh-client retry for read-only SSO RPC lookups.
export async function querySsoRpcWithRetry<T>(
  c: Context,
  principal: RlsPrincipal,
  runQuery: (client: PgQueryClient) => Promise<T>,
  context = 'sso_lookup',
): Promise<{ data: T, error: null } | { data: null, error: Error }> {
  const run = () => withRlsContext(c, principal, runQuery)
  try {
    return { data: await run(), error: null }
  }
  catch (firstError) {
    if (!isFreshPgClientRetryError(firstError))
      return { data: null, error: toError(firstError) }
    cloudlog({
      requestId: c.get('requestId'),
      context: `${context} - retrying query on fresh pg client`,
      error: firstError instanceof Error ? firstError.message : String(firstError),
    })
    await waitAuthPgRetryJitter()
    try {
      return { data: await run(), error: null }
    }
    catch (retryError) {
      return { data: null, error: toError(retryError) }
    }
  }
}

export async function querySsoEnforcementByDomain(
  c: Context,
  domain: string,
): Promise<{ data: getSsoEnforcementByDomain.Row[] | null, error: Error | null }> {
  return querySsoRpcWithRetry(
    c,
    { kind: 'anon' },
    client => getSsoEnforcementByDomain.run(client, { domain }),
    'domain_enforcement',
  )
}

export async function isEmailDomainSsoEnforced(c: Context, email: string): Promise<boolean> {
  const domain = email.split('@')[1]?.toLowerCase().trim()
  if (!domain)
    return false

  const { data, error } = await querySsoEnforcementByDomain(c, domain)
  if (error)
    throw error

  return data?.[0]?.enforce_sso === true
}
