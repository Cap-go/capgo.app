/**
 * `build_requests` lookups built on the shared `buildRequestsRef` base (lean scalar columns, never
 * `build_config`, `upload_url` or `last_error`). Each factory narrows it with `.extend(...)`; the
 * `limit(2)` guards keep the old `maybeSingle()` semantics: more than one row is an error for the caller.
 */
import { limit, orderBy, where } from '../../utils/reylo_clauses.ts'
import { buildRequestsRef } from '../../utils/shared_queries/ops.generated.ts'

/** The build requests of this builder job id (at most two rows, so a duplicated job id is detectable). */
export function buildRequestsByJob(jobId: string) {
  return buildRequestsRef.extend(where`${buildRequestsRef.$builder_job_id} = ${jobId}`, limit(2))
}

/** The build requests of this builder job id inside this app (at most two rows). */
export function buildRequestsByJobAndApp(jobId: string, appId: string) {
  return buildRequestsRef.extend(
    where`${buildRequestsRef.$builder_job_id} = ${jobId}`,
    where`${buildRequestsRef.$app_id} = ${appId}`,
    limit(2),
  )
}

/** The newest build request of this builder job id inside this app. */
export function latestBuildRequestByJobAndApp(appId: string, jobId: string) {
  return buildRequestsRef.extend(
    where`${buildRequestsRef.$app_id} = ${appId}`,
    where`${buildRequestsRef.$builder_job_id} = ${jobId}`,
    orderBy`${buildRequestsRef.$created_at} desc`,
    limit(1),
  )
}

/** The build requests of this job requested by this user, optionally narrowed to one app (at most two rows). */
export function buildRequestsByJobAndRequester(jobId: string, userId: string, appId: string | null) {
  return appId
    ? buildRequestsRef.extend(
        where`${buildRequestsRef.$builder_job_id} = ${jobId}`,
        where`${buildRequestsRef.$requested_by} = ${userId}`,
        where`${buildRequestsRef.$app_id} = ${appId}`,
        limit(2),
      )
    : buildRequestsRef.extend(
        where`${buildRequestsRef.$builder_job_id} = ${jobId}`,
        where`${buildRequestsRef.$requested_by} = ${userId}`,
        limit(2),
      )
}

/** The finished (succeeded, released or completed) build requests among these job ids of the app and org. */
export function finishedBuildRequestsByJobs(appId: string, ownerOrg: string, jobIds: string[]) {
  return buildRequestsRef.extend(
    where`${buildRequestsRef.$app_id} = ${appId}`,
    where`${buildRequestsRef.$owner_org} = ${ownerOrg}`,
    where`${buildRequestsRef.$status} IN ('succeeded', 'released', 'completed')`,
    where`${buildRequestsRef.$builder_job_id} = ANY(${jobIds})`,
  )
}
