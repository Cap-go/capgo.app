import type { Context } from 'hono'
import { closeClient, getPgClient } from './pg.ts'
import { shouldSkipVersionNotifications as shouldSkipVersionNotificationsQuery } from './queries.generated.ts'

// Internal monitoring apps upload and deploy a bundle every few minutes.
// Their releases must never email the org (Capgo staff got one per run).
const NOTIFICATION_SILENT_APP_IDS = new Set([
  // automations/replication-probe: uploads a candidate bundle every 15 minutes.
  'com.capgo.e2e.automations.db.replication.test',
])

export function isNotificationSilentApp(appId: string): boolean {
  return NOTIFICATION_SILENT_APP_IDS.has(appId)
}

/** Check the exact queued entity, independently of the app's onboarding state. */
export async function shouldSkipVersionNotifications(c: Context, appId: string, versionId: number, deploymentId?: number): Promise<boolean> {
  if (isNotificationSilentApp(appId))
    return true
  // Read the primary: replica lag must not make a newly created version look absent.
  const client = await getPgClient(c)
  try {
    const row = await shouldSkipVersionNotificationsQuery.run(client, {
      deploymentId: deploymentId ?? null,
      versionId,
      appId,
    })

    // Demo reset removes both the entity and its provenance. Old queue messages
    // for removed entities must not resurrect milestone notifications.
    return row?.skip_notifications ?? true
  }
  finally {
    await closeClient(c, client)
  }
}
