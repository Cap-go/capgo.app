import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { PgClient, PgQueryClient } from '../../utils/pg.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { BRES, simpleError } from '../../utils/hono.ts'
import { cloudlogErr } from '../../utils/logging.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { apikeyPrincipal, withRlsTransaction } from '../../utils/pg_rls.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { getAppOwnerOrg } from '../../utils/shared_queries/lookups.ts'
import { isValidAppId } from '../../utils/utils.ts'
import { deleteAppByAppId } from '../app_queries.generated.ts'
import { expireSimulatorSessions } from '../build/concurrency.ts'

// Version-related and app-related user-facing tables (have RLS)
export const APIKEY_DELETE_TABLES = ['app_versions_meta', 'channel_devices', 'channels', 'devices'] as const

// Internal tables that need the service connection. Keep daily_mau / daily_bandwidth /
// daily_build_time / daily_storage_hourly: they stay billable through deleted_apps for the rest of the cycle
// (anti-fraud, so deleting and recreating an app cannot reset usage).
// delete_old_deleted_apps purges them after 35 days, same as the dashboard deletion path.
// An app_id recreated in that window, even by another org, shares these rows on purpose;
// see docs/billing-usage-retention.md. App deletion is already authorized, so app-scoped
// org_users cleanup is internal; deploy_history has a "Deny delete" policy.
export const ADMIN_DELETE_TABLES = ['daily_version', 'version_usage', 'bandwidth_usage', 'storage_usage', 'device_usage', 'stats', 'org_users', 'deploy_history'] as const

// Each delete used to be its own PostgREST request whose error was ignored; a savepoint
// keeps that isolation for statements sharing the API-key transaction.
async function deleteAppRows(c: Context<MiddlewareKeyVariables>, client: PgClient | PgQueryClient, table: string, appId: string, inTransaction: boolean) {
  try {
    if (inTransaction)
      await client.query('SAVEPOINT delete_app_rows')
    await client.query(`DELETE FROM public.${table} WHERE app_id = $1`, [appId])
    if (inTransaction)
      await client.query('RELEASE SAVEPOINT delete_app_rows')
  }
  catch (error) {
    if (inTransaction)
      await client.query('ROLLBACK TO SAVEPOINT delete_app_rows')
    cloudlogErr({ requestId: c.get('requestId'), message: `error deleting ${table}`, error, app_id: appId })
  }
}

async function deleteAppData(c: Context<MiddlewareKeyVariables>, appId: string, apikey: Database['public']['Tables']['apikeys']['Row']): Promise<void> {
  const pg = await getPgClient(c)
  try {
    // Use the API key's RLS context for data queries - RLS will enforce access
    const apikeyRls = apikeyPrincipal(c, apikey.key)

    // The app's org, read before any row is deleted: simulator sessions of a device that
    // stopped by itself are settled for this org below, before the apps row goes away.
    const appOwnerOrg = await withRlsTransaction(pg, apikeyRls, client =>
      getAppOwnerOrg(client, appId),
    ).catch((error) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'error settling simulator sessions', error, app_id: appId })
      return null
    })

    // R2 bundle storage (orgs/{org}/apps/{app}/) and the app icon (images/org/{org}/{app}/)
    // are removed by the on_app_delete trigger, in bounded passes, after the apps row is gone.

    // User-facing tables (have RLS): deleted under the API key, each failure ignored like before
    await withRlsTransaction(pg, apikeyRls, async (client) => {
      for (const table of APIKEY_DELETE_TABLES)
        await deleteAppRows(c, client, table, appId, true)
    }).catch(error => cloudlogErr({ requestId: c.get('requestId'), message: 'error deleting app rows', error, app_id: appId }))

    // Internal stats tables have restrictive RLS policies: delete on the service connection
    for (const table of ADMIN_DELETE_TABLES)
      await deleteAppRows(c, pg, table, appId, false)

    // Delete versions (last) - needs admin because no DELETE policy for anon role
    await deleteAppRows(c, pg, 'app_versions', appId, false)

    // A simulator whose device stopped by itself is billed up to that stop: settle it now, before the
    // apps delete trigger settles the sessions still open at the current time.
    if (appOwnerOrg) {
      await expireSimulatorSessions(c, appOwnerOrg)
        .catch(error => cloudlogErr({ requestId: c.get('requestId'), message: 'error settling simulator sessions', error, app_id: appId }))
    }

    // Finally delete the app - needs admin because no DELETE policy for anon role
    try {
      await deleteAppByAppId.run(pg, { appId })
    }
    catch (dbError) {
      throw simpleError('cannot_delete_app', 'Cannot delete app', { supabaseError: dbError })
    }
  }
  finally {
    closeClient(c, pg)
  }
}

export async function deleteApp(c: Context<MiddlewareKeyVariables>, appId: string, apikey: Database['public']['Tables']['apikeys']['Row']): Promise<Response> {
  if (!appId) {
    throw simpleError('missing_app_id', 'Missing app_id')
  }
  if (!isValidAppId(appId)) {
    throw simpleError('invalid_app_id', 'App ID must be a reverse domain string', { app_id: appId })
  }
  // Auth context is already set by middlewareKey
  if (!(await checkPermission(c, 'app.delete', { appId }))) {
    throw simpleError('cannot_delete_app', 'You can\'t access this app', { app_id: appId })
  }

  await deleteAppData(c, appId, apikey)

  return c.json(BRES)
}
