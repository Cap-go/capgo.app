import type { Context } from 'hono'
import type { Advisory, AdvisoryAffected, AdvisoryMatchStatus } from '../../shared/security_advisory.ts'
import type { CompiledAdvisoryAffected } from './security_advisory_matching.ts'
import { loadAllAppsReportedPackages } from './app_native_packages.ts'
import { closeClient, getPgClient } from './pg.ts'
import { getSecurityUpdatesOptInSummary } from './queries.generated.ts'
import type { SecurityAdvisoryBentoEmailStats } from './security_advisory_bento_stats.ts'
import { loadSecurityAdvisoryBentoEmailStatsBatch } from './security_advisory_bento_stats.ts'
import { loadSecurityAdvisoryFeed } from './security_advisory_feed.ts'
import { compileAdvisory, resolveWorstStatusForCompiledEntries } from './security_advisory_matching.ts'

export interface SecurityUpdatePatchRow {
  ghsa_id: string
  advisory_title: string
  severity: Advisory['severity']
  package: string
  affected_range: string
  patched_version: string | null
  created_at: string
}

export interface SecurityAdvisoryAdminRow {
  ghsa_id: string
  title: string
  severity: Advisory['severity']
  published_at: string
  packages: AdvisoryAffected[]
  email: SecurityAdvisoryBentoEmailStats
  adoption: AdvisoryAdoptionSummary
}

export interface SecurityUpdatesOptInSummary {
  users_opted_in: number
  orgs_opted_in: number
  apps_in_opted_in_orgs: number
}

export interface AdvisoryAdoptionSummary {
  apps_patched: number
  apps_vulnerable: number
  apps_unknown: number
  /** Apps with at least one in-scope package match for this advisory. */
  apps_relevant: number
}

export interface AdoptionScope {
  method: 'bundle_reported_packages'
  apps_total: number
  note: string
}

export interface AdminSecurityUpdatesTrackingResponse {
  generated_at: string
  feed_generated_at: string
  patches: SecurityUpdatePatchRow[]
  advisories: SecurityAdvisoryAdminRow[]
  opt_in: SecurityUpdatesOptInSummary
  adoption_by_advisory: Record<string, AdvisoryAdoptionSummary>
  adoption_scope: AdoptionScope
}

export function flattenPatches(advisories: readonly Advisory[]): SecurityUpdatePatchRow[] {
  const rows: SecurityUpdatePatchRow[] = []
  for (const advisory of advisories) {
    for (const affected of advisory.affected) {
      rows.push({
        ghsa_id: advisory.ghsa_id,
        advisory_title: advisory.title,
        severity: advisory.severity,
        package: affected.package,
        affected_range: affected.affected_range,
        patched_version: affected.patched_version,
        created_at: advisory.published_at,
      })
    }
  }
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at))
}

async function loadDbTrackingData(c: Context): Promise<{
  perAppPackages: Map<string, Map<string, string>>
  optIn: SecurityUpdatesOptInSummary
}> {
  const pg = await getPgClient(c)
  try {
    const [perAppResult, optInResult] = await Promise.allSettled([
      loadAllAppsReportedPackages(pg),
      getSecurityUpdatesOptInSummary.run(pg),
    ])
    if (perAppResult.status === 'rejected')
      throw perAppResult.reason
    if (optInResult.status === 'rejected')
      throw optInResult.reason

    const row = optInResult.value
    return {
      perAppPackages: perAppResult.value,
      optIn: {
        users_opted_in: row.users_opted_in ?? 0,
        orgs_opted_in: row.orgs_opted_in ?? 0,
        apps_in_opted_in_orgs: row.apps_in_opted_in_orgs ?? 0,
      },
    }
  }
  finally {
    closeClient(c, pg)
  }
}

function emptyAdoptionSummary(): AdvisoryAdoptionSummary {
  return {
    apps_patched: 0,
    apps_vulnerable: 0,
    apps_unknown: 0,
    apps_relevant: 0,
  }
}

interface SinglePackageAdoptionTask {
  index: number
  versionCounts: Map<string, number>
  entries: readonly CompiledAdvisoryAffected[]
}

interface MultiPackageGroupMemo {
  pkgKey: string
  entries: readonly CompiledAdvisoryAffected[]
  statusByVersion: Map<string, AdvisoryMatchStatus>
}

interface MultiPackageAdoptionTask {
  index: number
  groups: readonly MultiPackageGroupMemo[]
  appsPatched: number
  appsVulnerable: number
  appsUnknown: number
  appsRelevant: number
}

/**
 * Summarize adoption across all advisories in one pass over `perAppPackages`.
 * Single-package advisories aggregate from `Map<pkgKey, Map<version, count>>`;
 * multi-package advisories memoize `(group, version)` status per package group.
 */
export function summarizeAdoptionForAdvisories(
  advisories: readonly Advisory[],
  perAppPackages: ReadonlyMap<string, ReadonlyMap<string, string>>,
): AdvisoryAdoptionSummary[] {
  const summaries: AdvisoryAdoptionSummary[] = advisories.map(() => emptyAdoptionSummary())
  if (advisories.length === 0 || perAppPackages.size === 0)
    return summaries

  const singlePackageCountsByKey = new Map<string, Map<string, number>>()
  const singlePackageTracked: { pkgKey: string, versionCounts: Map<string, number> }[] = []
  const singlePackageTasks: SinglePackageAdoptionTask[] = []
  const multiPackageTasks: MultiPackageAdoptionTask[] = []

  for (let i = 0; i < advisories.length; i++) {
    const compiled = compileAdvisory(advisories[i]!)
    if (compiled.packageGroups.length === 0)
      continue

    if (compiled.packageGroups.length === 1) {
      const group = compiled.packageGroups[0]!
      let versionCounts = singlePackageCountsByKey.get(group.pkgKey)
      if (!versionCounts) {
        versionCounts = new Map<string, number>()
        singlePackageCountsByKey.set(group.pkgKey, versionCounts)
        singlePackageTracked.push({ pkgKey: group.pkgKey, versionCounts })
      }
      singlePackageTasks.push({
        index: i,
        versionCounts,
        entries: group.entries,
      })
    }
    else {
      multiPackageTasks.push({
        index: i,
        groups: compiled.packageGroups.map(group => ({
          pkgKey: group.pkgKey,
          entries: group.entries,
          statusByVersion: new Map<string, AdvisoryMatchStatus>(),
        })),
        appsPatched: 0,
        appsVulnerable: 0,
        appsUnknown: 0,
        appsRelevant: 0,
      })
    }
  }

  if (singlePackageTracked.length === 0 && multiPackageTasks.length === 0)
    return summaries

  for (const packages of perAppPackages.values()) {
    if (singlePackageTracked.length > 0) {
      if (singlePackageTracked.length <= packages.size) {
        for (let i = 0; i < singlePackageTracked.length; i++) {
          const tracked = singlePackageTracked[i]!
          const version = packages.get(tracked.pkgKey)
          if (version !== undefined)
            tracked.versionCounts.set(version, (tracked.versionCounts.get(version) ?? 0) + 1)
        }
      }
      else {
        for (const [pkgKey, version] of packages) {
          const versionCounts = singlePackageCountsByKey.get(pkgKey)
          if (versionCounts)
            versionCounts.set(version, (versionCounts.get(version) ?? 0) + 1)
        }
      }
    }

    for (let m = 0; m < multiPackageTasks.length; m++) {
      const task = multiPackageTasks[m]!
      let worstRank = 0
      for (let g = 0; g < task.groups.length; g++) {
        const group = task.groups[g]!
        const version = packages.get(group.pkgKey)
        if (version === undefined)
          continue

        let status = group.statusByVersion.get(version)
        if (status === undefined) {
          status = resolveWorstStatusForCompiledEntries(version, group.entries)
          group.statusByVersion.set(version, status)
        }

        if (status === 'affected') {
          worstRank = 3
          break
        }
        if (status === 'unknown') {
          worstRank = 2
        }
        else if (worstRank === 0) {
          worstRank = 1
        }
      }

      if (worstRank === 0)
        continue
      task.appsRelevant++
      if (worstRank === 3)
        task.appsVulnerable++
      else if (worstRank === 1)
        task.appsPatched++
      else
        task.appsUnknown++
    }
  }

  for (let i = 0; i < singlePackageTasks.length; i++) {
    const task = singlePackageTasks[i]!
    let appsPatched = 0
    let appsVulnerable = 0
    let appsUnknown = 0
    let appsRelevant = 0

    for (const [version, count] of task.versionCounts) {
      const status = resolveWorstStatusForCompiledEntries(version, task.entries)
      appsRelevant += count
      if (status === 'affected')
        appsVulnerable += count
      else if (status === 'patched')
        appsPatched += count
      else
        appsUnknown += count
    }

    summaries[task.index] = {
      apps_patched: appsPatched,
      apps_vulnerable: appsVulnerable,
      apps_unknown: appsUnknown,
      apps_relevant: appsRelevant,
    }
  }

  for (let i = 0; i < multiPackageTasks.length; i++) {
    const task = multiPackageTasks[i]!
    summaries[task.index] = {
      apps_patched: task.appsPatched,
      apps_vulnerable: task.appsVulnerable,
      apps_unknown: task.appsUnknown,
      apps_relevant: task.appsRelevant,
    }
  }

  return summaries
}

export function summarizeAdoptionForAdvisory(
  advisory: Advisory,
  perAppPackages: Map<string, Map<string, string>>,
): AdvisoryAdoptionSummary {
  return summarizeAdoptionForAdvisories([advisory], perAppPackages)[0]!
}

export async function buildAdminSecurityUpdatesTracking(
  c: Context,
): Promise<AdminSecurityUpdatesTrackingResponse> {
  const feed = await loadSecurityAdvisoryFeed(c)

  const [dbResult, emailResult] = await Promise.allSettled([
    loadDbTrackingData(c),
    loadSecurityAdvisoryBentoEmailStatsBatch(
      c,
      feed.advisories.map(advisory => advisory.ghsa_id),
    ),
  ])
  if (dbResult.status === 'rejected')
    throw dbResult.reason
  if (emailResult.status === 'rejected')
    throw emailResult.reason

  const { perAppPackages, optIn } = dbResult.value
  const emailByGhsa = emailResult.value

  const adoptionScope: AdoptionScope = {
    method: 'bundle_reported_packages',
    apps_total: perAppPackages.size,
    note: 'Adoption uses production channel bundle native_packages when set, else the latest upload, for every app. GHSA range checks run in the API, not in SQL.',
  }

  const adoptions = summarizeAdoptionForAdvisories(feed.advisories, perAppPackages)
  const adoptionByAdvisory: Record<string, AdvisoryAdoptionSummary> = {}
  const advisories: SecurityAdvisoryAdminRow[] = []

  for (let i = 0; i < feed.advisories.length; i++) {
    const advisory = feed.advisories[i]!
    const emailKey = advisory.ghsa_id.trim().toUpperCase()
    const email = emailByGhsa.get(emailKey) ?? {
      sent: 0,
      delivered: 0,
      opened: 0,
      opt_outs: 0,
      bento_configured: true,
      partial: true,
    }
    const adoption = adoptions[i]!
    adoptionByAdvisory[advisory.ghsa_id] = adoption
    advisories.push({
      ghsa_id: advisory.ghsa_id,
      title: advisory.title,
      severity: advisory.severity,
      published_at: advisory.published_at,
      packages: advisory.affected,
      email,
      adoption,
    })
  }

  return {
    generated_at: new Date().toISOString(),
    feed_generated_at: feed.generated_at,
    patches: flattenPatches(feed.advisories),
    advisories,
    opt_in: optIn,
    adoption_by_advisory: adoptionByAdvisory,
    adoption_scope: adoptionScope,
  }
}
