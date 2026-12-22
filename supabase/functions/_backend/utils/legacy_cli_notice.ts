import type { Context } from 'hono'
import { greaterOrEqual, tryParse } from '@std/semver'
import { isBentoConfigured } from './bento.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { sendNotifOrgCached } from './notifications.ts'
import { closeClient, getPgExecutor, getPgClient } from './pg.ts'
import { getLegacyCliNoticeTarget } from './queries.generated.ts'
import { checkKey } from './supabase.ts'

/** Bento event: the email asking to upgrade the CLI lives in Bento. */
export const LEGACY_CLI_UPGRADE_EVENT = 'user:cli_upgrade_required'
/**
 * First CLI that calls only the Capgo API. CLIs up to 8.90.0 still send supabase-js
 * PostgREST-shaped calls to sb.capgo.app; the snippet routes them to
 * `/private/legacy_cli/rest`, which answers them from our own Postgres. They keep
 * working: there is no cutoff date. The email only recommends upgrading.
 */
export const FIRST_API_ONLY_CLI = '8.90.1'
const UPGRADE_COMMAND = 'npm i -D @capgo/cli@latest'
const CHANGELOG_URL = 'https://github.com/Cap-go/capgo/blob/main/cli/CHANGELOG.md'
/** At most one reminder per user and per week while they keep running an old CLI. */
const REMINDER_CRON = '0 0 * * 1'

const firstApiOnlyCli = tryParse(FIRST_API_ONLY_CLI)!

/** True for a CLI version that still uses the supabase-js call shape (served by the legacy CLI route). */
export function isLegacySdkCli(version: string | undefined): boolean {
  const parsed = version ? tryParse(version.trim()) : undefined
  return !!parsed && !greaterOrEqual(parsed, firstApiOnlyCli)
}

/**
 * Emails the owner of the API key (Bento event LEGACY_CLI_UPGRADE_EVENT) when a CLI older than
 * FIRST_API_ONLY_CLI fetches its config, recommending an upgrade. Those CLIs still work.
 * Best effort: never fails the config request.
 */
export async function notifyLegacyCliUpgrade(c: Context, input: { capgkey: string, cliVersion: string }) {
  if (!isBentoConfigured(c) || !isLegacySdkCli(input.cliVersion))
    return

  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    const apikey = await checkKey(c, input.capgkey)
    if (!apikey)
      return

    pgClient = await getPgClient(c, true)
    const pgSession = getPgExecutor(pgClient)
    // notifications rows are keyed by org: use the user's oldest org, preferring one they administer.
    const target = await getLegacyCliNoticeTarget.run(pgSession, { userId: apikey.user_id })
    if (!target)
      return

    const sent = await sendNotifOrgCached(c, LEGACY_CLI_UPGRADE_EVENT, {
      cli_version: input.cliVersion,
      minimum_cli_version: FIRST_API_ONLY_CLI,
      upgrade_command: UPGRADE_COMMAND,
      changelog_url: CHANGELOG_URL,
    }, target.orgId, `user:${apikey.user_id}`, REMINDER_CRON, target.email, pgSession)
    if (sent)
      cloudlog({ requestId: c.get('requestId'), message: 'Legacy CLI upgrade email sent', user_id: apikey.user_id, cli_version: input.cliVersion })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Legacy CLI upgrade email failed', cli_version: input.cliVersion, error: serializeError(error) })
  }
  finally {
    if (pgClient)
      await closeClient(c, pgClient)
  }
}
