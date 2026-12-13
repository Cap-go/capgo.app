import type { ReyloRows } from '../reylo.generated.ts'
import type { getPgExecutor } from './pg.ts'
import { sql } from '../plugin_runtime/utils/pg_sql.ts'

export async function tryCompletePendingAppOnboarding(tx: Pick<ReturnType<typeof getPgExecutor>, 'execute'>, { appId }: { appId: string }) {
  await tx.execute<ReyloRows['tryCompletePendingAppOnboarding']>(sql`SELECT public.try_complete_pending_onboarding_if_setup_done(${appId})`)
}
