import type { PgExecutor, PgTransaction } from '../plugin_runtime/utils/pg_executor.ts'
import type { getPgExecutor } from './pg.ts'
import { lockAppOnboardingForUpdate } from './billing_queries.generated.ts'
import { quickError } from './hono.ts'
import { getAppOwnerOrg } from './shared_queries/lookups.ts'
import { lockRbacOrg } from './shared_queries/ops.generated.ts'

type Transaction = Parameters<Parameters<ReturnType<typeof getPgExecutor>['transaction']>[0]>[0]
class AppOnboardingScopeChanged extends Error {}

// Retry only after the transaction rolls back, releasing the old org and app
// locks. Taking a second org lock while holding the app row can deadlock.
export async function retryAppOnboardingWrite<T>(
  database: Pick<ReturnType<typeof getPgExecutor>, 'transaction'>,
  operation: (tx: Transaction) => Promise<T>,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await database.transaction(operation)
    }
    catch (error) {
      if (!(error instanceof AppOnboardingScopeChanged))
        throw error
      if (attempt === 2)
        throw quickError(409, 'app_scope_changed', 'The app changed organizations during setup. Please try again.')
    }
  }
  throw new Error('Onboarding retry limit exhausted')
}

// Match membership/role revocation's org -> app lock order. Both reads are
// exact app_id primary-key lookups; the org advisory lock lasts until commit.
export async function lockAppOnboardingForWrite(
  tx: PgExecutor | PgTransaction,
  appId: string,
) {
  const ownerOrg = await getAppOwnerOrg(tx, appId)
  if (!ownerOrg)
    return null
  await lockRbacOrg.run(tx, { orgId: ownerOrg })
  const current = await lockAppOnboardingForUpdate.run(tx, { appId })
  // A concurrent organization transfer must be retried under its new lock.
  if (current && current.owner_org !== ownerOrg)
    throw new AppOnboardingScopeChanged()
  return current ?? null
}
