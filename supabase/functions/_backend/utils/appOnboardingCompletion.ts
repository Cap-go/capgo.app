import type { PgExecutor, PgTransaction } from '../plugin_runtime/utils/pg_executor.ts'
import { tryCompletePendingAppOnboarding as tryCompletePendingAppOnboardingQuery } from './billing_queries.generated.ts'

export async function tryCompletePendingAppOnboarding(tx: PgExecutor | PgTransaction, { appId }: { appId: string }) {
  await tryCompletePendingAppOnboardingQuery.run(tx, { appId })
}
