import type { JsonInput } from 'reylo'
import type { getPgExecutor } from './pg.ts'
import { z } from 'zod'
import {
  applyAppOnboardingSignals,
  listDueAppOnboardingIds,
  lockAppsForOnboardingRefresh,
  readAppOnboardingSignals,
  seedAppOnboardingRows,
  setOnboardingRefreshTimeouts,
} from './billing_queries.generated.ts'

export const ONBOARDING_APPS_PER_MESSAGE = 25
export const ONBOARDING_MESSAGES_PER_MINUTE = 4
export const onboardingRefreshBody = z.object({
  appIds: z.array(z.string().min(1)).min(1).max(ONBOARDING_APPS_PER_MESSAGE),
  queuedAt: z.iso.datetime(),
})

export async function refreshAppOnboardingBatch(
  database: Pick<ReturnType<typeof getPgExecutor>, 'transaction'>,
  body: z.infer<typeof onboardingRefreshBody>,
) {
  return database.transaction(async (tx) => {
    await setOnboardingRefreshTimeouts.run(tx)

    // Messages queued before app_onboarding was deployed have no state row.
    // Seed one here so those batches remain processable after the migration.
    await seedAppOnboardingRows.run(tx, { appIds: body.appIds })

    // Avoid reading large signal tables for messages already covered by a
    // later refresh. Recheck this after locking because another worker may win.
    const dueApps = await listDueAppOnboardingIds.run(tx, {
      appIds: body.appIds,
      queuedAt: body.queuedAt,
    })
    if (!dueApps.length)
      return 0

    const dueIds = dueApps.map(app => app.app_id)
    // Preserve the old cron's PostgreSQL evidence and date precision. Each
    // lateral aggregate starts from an indexed app_id and returns one row.
    const signals = await readAppOnboardingSignals.run(tx, { dueIds })

    await lockAppsForOnboardingRefresh.run(tx, { dueIds })
    const applied = await applyAppOnboardingSignals.run(tx, {
      signals: signals as unknown as JsonInput,
      queuedAt: body.queuedAt,
    })
    return applied.length
  })
}
