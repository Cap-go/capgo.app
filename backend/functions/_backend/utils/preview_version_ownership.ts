import type { Context } from 'hono'
import type { PgClient } from './pg.ts'
import { quickError } from './hono.ts'
import { closeClient, getPgClient, getPgExecutor } from './pg.ts'
import { setRequestApikeyHeader } from './pg_rls.ts'
import { checkPreviewVersionOwnership } from './queries.generated.ts'

/**
 * Applies the creator rule of the `enforce_preview_bundle_ownership` trigger to routes that act on
 * a version without updating `app_versions` as the caller: an `app_preview` key may only use
 * versions it created. Every other caller passes.
 *
 * `current_app_preview_apikey_rbac_id` reads the key from the request headers setting and is not
 * executable by `anon`, so the check keeps the connection role and sets only that header.
 * Pass `pg` to reuse the route's primary connection. A failed query throws, so the route stops.
 */
export async function requirePreviewVersionOwnership(c: Context, versionId: number, pg?: PgClient): Promise<void> {
  const apikey = c.get('capgkey') as string | undefined
  if (!apikey)
    return

  const client = pg ?? await getPgClient(c)
  let allowed = false
  try {
    // The header query binds the key, so keep this transaction out of the query log.
    allowed = await getPgExecutor(client, { logger: false }).transaction(async (tx) => {
      await setRequestApikeyHeader(tx, apikey)
      const result = await checkPreviewVersionOwnership.run(tx, { versionId })
      return result.allowed === true
    })
  }
  finally {
    if (!pg)
      closeClient(c, client)
  }
  if (!allowed)
    quickError(403, 'preview_version_not_owned', 'This API key can only use versions it created', { version_id: versionId })
}
