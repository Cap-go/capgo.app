import type { Context } from 'hono'
import type { PgClient, PgQueryClient } from '../../utils/pg.ts'
import {
  nativeBuildQueueTierFromPriority,
  type NativeBuildQueueTier,
} from '../../utils/native_build_queue_priority.ts'
import { getOrgNativeBuildQueuePriority } from '../queries.generated.ts'

export interface OrgNativeBuildQueuePriority {
  planName: string
  priority: number
  tier: NativeBuildQueueTier
}

export async function readOrgNativeBuildQueuePriority(
  client: PgClient | PgQueryClient,
  orgId: string,
): Promise<OrgNativeBuildQueuePriority> {
  const row = await getOrgNativeBuildQueuePriority.run(client, { orgId })

  const planName = row?.plan_name ?? 'Solo'
  const priority = Number(row?.native_build_queue_priority)

  if (!Number.isInteger(priority) || priority <= 0) {
    throw new Error('Native build queue priority is not configured for plan')
  }

  return {
    planName,
    priority,
    tier: nativeBuildQueueTierFromPriority(priority),
  }
}

export async function resolveOrgNativeBuildQueuePriority(c: Context, orgId: string): Promise<OrgNativeBuildQueuePriority> {
  const { getPgClient, closeClient } = await import('../../utils/pg.ts')
  const client = await getPgClient(c)
  try {
    return await readOrgNativeBuildQueuePriority(client, orgId)
  }
  finally {
    closeClient(c, client)
  }
}
