import type { Context } from 'hono'
import { fetchAppStoreLiveVersion, partitionReleasedHoldVersions } from '../utils/app_store_lookup.ts'
import { BRES, createHono, middlewareAPISecret } from '../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { version } from '../utils/version.ts'
import {
  listChannelsWithReviewHold,
  releaseChannelReviewHoldVersions,
} from './queries.generated.ts'

export const app = createHono('', version)

const MAX_CHANNELS_PER_RUN = 500
const MAX_APPS_PER_RUN = 100
const LOOKUP_CONCURRENCY = 4
const LOOKUP_TIMEOUT_MS = 4_000
const TIME_BUDGET_MS = 9_000

interface HeldChannelRow {
  id: number
  app_id: string
  name: string
  review_hold_versions: string[]
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
) {
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      await worker(items[index])
    }
  })
  await Promise.all(workers)
}

export async function runReviewHoldReleaseSweep(
  c: Context,
  options: {
    fetchImpl?: typeof fetch
    nowMs?: () => number
  } = {},
) {
  const nowMs = options.nowMs ?? (() => Date.now())
  const startedAt = nowMs()
  const pg = await getPgClient(c)
  let checkedApps = 0
  let releasedChannels = 0
  let releasedVersions = 0
  let lookupErrors = 0

  try {
    const rawRows = await listChannelsWithReviewHold.run(pg, { maxRows: MAX_CHANNELS_PER_RUN })
    const channelsByApp = new Map<string, HeldChannelRow[]>()
    for (const row of rawRows) {
      const held = Array.isArray(row.review_hold_versions)
        ? row.review_hold_versions.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        : []
      if (held.length === 0)
        continue
      const list = channelsByApp.get(row.app_id)
      if (!list) {
        if (channelsByApp.size >= MAX_APPS_PER_RUN)
          continue
        channelsByApp.set(row.app_id, [{ id: Number(row.id), app_id: row.app_id, name: row.name, review_hold_versions: held }])
      }
      else {
        list.push({ id: Number(row.id), app_id: row.app_id, name: row.name, review_hold_versions: held })
      }
    }

    const appEntries = [...channelsByApp.entries()]
    const releasePlans: Array<{ channel: HeldChannelRow, released: string[], liveVersion: string }> = []

    await runWithConcurrency(appEntries, LOOKUP_CONCURRENCY, async ([appId, channels]) => {
      if (nowMs() - startedAt >= TIME_BUDGET_MS)
        return
      checkedApps++
      const lookup = await fetchAppStoreLiveVersion(appId, {
        timeoutMs: LOOKUP_TIMEOUT_MS,
        fetchImpl: options.fetchImpl,
      })
      if (lookup.error) {
        lookupErrors++
        cloudlog({
          requestId: c.get('requestId'),
          message: 'App Store lookup failed during review hold sweep',
          app_id: appId,
          error: lookup.error,
        })
        return
      }
      if (!lookup.liveVersion)
        return
      for (const channel of channels) {
        const { released } = partitionReleasedHoldVersions(channel.review_hold_versions, lookup.liveVersion)
        if (released.length > 0)
          releasePlans.push({ channel, released, liveVersion: lookup.liveVersion })
      }
    })

    for (const plan of releasePlans) {
      try {
        const updated = await releaseChannelReviewHoldVersions.run(pg, {
          channelId: plan.channel.id,
          appId: plan.channel.app_id,
          releasedVersions: plan.released,
        })
        if (updated) {
          releasedChannels++
          releasedVersions += plan.released.length
          cloudlog({
            requestId: c.get('requestId'),
            message: 'Auto-released channel review hold versions live on App Store',
            app_id: plan.channel.app_id,
            channel: plan.channel.name,
            live_version: plan.liveVersion,
            released_versions: plan.released,
          })
        }
      }
      catch (updateError) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Failed to release review hold versions for channel',
          app_id: plan.channel.app_id,
          channel_id: plan.channel.id,
          error: updateError instanceof Error ? updateError.message : String(updateError),
        })
      }
    }

    return {
      checkedApps,
      releasedChannels,
      releasedVersions,
      lookupErrors,
      durationMs: nowMs() - startedAt,
    }
  }
  finally {
    closeClient(c, pg)
  }
}

app.post('/', middlewareAPISecret, async (c) => {
  const summary = await runReviewHoldReleaseSweep(c)
  return c.json({ ...BRES, ...summary })
})
