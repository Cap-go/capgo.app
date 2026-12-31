import type { OptionsBase } from '../schemas/base'
import { intro, log, outro } from '@clack/prompts'
import { Table } from '@sauber/table'
import { trackEvent } from '../analytics/track'
import { runCliPreflight } from '../api/preflight'
import { checkAlerts } from '../api/update'
import {
  createCapgoClient,
  fetchCliMembers2faStatus,
  fetchCliMembersPasswordPolicyStatus,
  fetchCliOrganization,
  findSavedKey,
  formatError,
  invokeCapgoCliApi,
} from '../utils'

interface PasswordPolicyConfig {
  enabled: boolean
  min_length: number
  require_uppercase: boolean
  require_number: boolean
  require_special: boolean
}

interface MemberInfo {
  uid: string
  email: string
  role: string
  is_tmp: boolean
  has_2fa: boolean
  password_policy_compliant: boolean
}

interface DisplayOptions {
  orgName: string
  hasPasswordPolicy: boolean
}

function displayMembers(data: MemberInfo[], options: DisplayOptions, silent: boolean) {
  if (silent)
    return

  if (!data.length) {
    log.error('No members found')
    return
  }

  const t = new Table()
  t.headers = options.hasPasswordPolicy
    ? ['Email', 'Role', 'Status', '2FA Enabled', 'Password Policy']
    : ['Email', 'Role', 'Status', '2FA Enabled']
  t.rows = []

  for (const row of data) {
    const status = row.is_tmp ? 'Invited' : 'Active'
    const has2FA = row.has_2fa ? '✓ Yes' : '✗ No'
    const passwordCompliant = row.password_policy_compliant ? '✓ Compliant' : '✗ Non-compliant'

    const rowData = [
      row.email,
      row.role,
      status,
      has2FA,
    ]

    if (options.hasPasswordPolicy) {
      rowData.push(passwordCompliant)
    }

    t.rows.push(rowData)
  }

  log.success(`Members of "${options.orgName}"`)
  log.success(t.toString())
}

function firstStatusByUserId<T extends { user_id: string }>(statuses: T[] | null) {
  if (!statuses?.length)
    return

  const byUserId = new Map<string, T>()
  for (const status of statuses) {
    if (!byUserId.has(status.user_id))
      byUserId.set(status.user_id, status)
  }
  return byUserId
}

export async function listMembersInternal(orgId: string, options: OptionsBase, silent = false) {
  if (!silent) {
    intro('List organization members')
    await checkAlerts()
  }

  const enrichedOptions: OptionsBase = {
    ...options,
    apikey: options.apikey || findSavedKey(),
  }

  if (!enrichedOptions.apikey) {
    if (!silent)
      log.error('Missing API key, you need to provide an API key to list members')
    throw new Error('Missing API key')
  }

  if (!orgId) {
    if (!silent)
      log.error('Missing argument, you need to provide an organization ID')
    throw new Error('Missing organization id')
  }

  const client = await createCapgoClient(
    enrichedOptions.apikey,
    enrichedOptions.apiHost,
  )
  const httpOptions = {
    apiHost: enrichedOptions.apiHost,
  }
  await runCliPreflight(client, { orgId, permission: 'org.read_members' }, { silent, permissionDeniedMessage: `Insufficient permissions to list members of organization ${orgId}` })

  // Members and their 2FA status do not depend on the org row: fetch all three at once.
  const membersRequest = invokeCapgoCliApi<Array<{
    uid: string
    email: string
    role: string
    is_tmp: boolean
  }>>(`organization/members?orgId=${encodeURIComponent(orgId)}`, {
    apikey: enrichedOptions.apikey!,
    method: 'GET',
    body: undefined,
    apiHost: enrichedOptions.apiHost,
  })
  const membersStatusRequest = fetchCliMembers2faStatus(enrichedOptions.apikey!, orgId, httpOptions)
    .then(data => ({ data, error: null }), (error: unknown) => ({ data: null, error }))

  let orgData: Awaited<ReturnType<typeof fetchCliOrganization>>
  try {
    orgData = await fetchCliOrganization(enrichedOptions.apikey!, orgId, httpOptions)
  }
  catch (orgError) {
    if (!silent)
      log.error(`Cannot get organization details: ${formatError(orgError)}`)
    throw new Error(`Cannot get organization details: ${formatError(orgError)}`)
  }

  const passwordPolicyConfig = orgData.password_policy_config as unknown as PasswordPolicyConfig | null
  const hasPasswordPolicy = passwordPolicyConfig?.enabled ?? false

  if (!silent)
    log.info(`Getting members of "${orgData.name}" from Capgo`)

  const { data: members, error: membersError } = await membersRequest

  if (membersError) {
    if (!silent)
      log.error(`Cannot get organization members: ${formatError(membersError)}`)
    throw new Error(`Cannot get organization members: ${formatError(membersError)}`)
  }

  const { data: membersStatus, error: statusError } = await membersStatusRequest
  if (statusError) {
    if (!silent) {
      const message = formatError(statusError)
      if (message.includes('NO_RIGHTS')) {
        log.warn('You need super_admin rights to view 2FA status of members')
      }
      else {
        log.error(`Cannot get 2FA status: ${message}`)
      }
    }
  }

  let passwordPolicyStatus: Array<{ user_id: string, password_policy_compliant: boolean }> | null = null
  if (hasPasswordPolicy) {
    try {
      const policyStatus = await fetchCliMembersPasswordPolicyStatus(enrichedOptions.apikey!, orgId, httpOptions)
      passwordPolicyStatus = policyStatus
    }
    catch (policyError) {
      if (!silent) {
        const message = formatError(policyError)
        if (message.includes('NO_RIGHTS')) {
          log.warn('You need super_admin rights to view password policy compliance status')
        }
        else {
          log.warn(`Cannot get password policy status: ${message}`)
        }
      }
    }
  }

  // Merge member info with 2FA status and password policy status
  const twoFaByUserId = firstStatusByUserId(membersStatus)
  const policyByUserId = firstStatusByUserId(passwordPolicyStatus)
  const memberInfoList: MemberInfo[] = (members || []).map((m) => {
    const twoFaStatus = twoFaByUserId?.get(m.uid)
    const pwPolicyStatus = policyByUserId?.get(m.uid)
    return {
      uid: m.uid,
      email: m.email,
      role: m.role,
      is_tmp: m.is_tmp,
      has_2fa: twoFaStatus?.['2fa_enabled'] ?? false,
      password_policy_compliant: pwPolicyStatus?.password_policy_compliant ?? false,
    }
  })

  void trackEvent({ channel: 'organization', event: 'Org Members Listed', tags: { member_count: memberInfoList.length, with_2fa_count: memberInfoList.filter(m => m.has_2fa).length } })

  if (!silent) {
    log.info(`Members found: ${memberInfoList.length}`)

    // Display security enforcement status
    log.info('')
    log.info('Security Settings:')
    if (orgData.enforcing_2fa) {
      log.info(`  🔐 2FA enforcement: ENABLED`)
    }
    else {
      log.info(`  2FA enforcement: Disabled`)
    }

    if (hasPasswordPolicy) {
      log.info(`  🔑 Password policy: ENABLED`)
      log.info(`     - Minimum length: ${passwordPolicyConfig!.min_length} characters`)
      log.info(`     - Require uppercase: ${passwordPolicyConfig!.require_uppercase ? 'Yes' : 'No'}`)
      log.info(`     - Require number: ${passwordPolicyConfig!.require_number ? 'Yes' : 'No'}`)
      log.info(`     - Require special: ${passwordPolicyConfig!.require_special ? 'Yes' : 'No'}`)
    }
    else {
      log.info(`  Password policy: Disabled`)
    }

    if (orgData.require_apikey_expiration) {
      log.info(`  ⏰ API key expiration required: ENABLED`)
      if (orgData.max_apikey_expiration_days) {
        log.info(`     - Maximum expiration: ${orgData.max_apikey_expiration_days} days`)
      }
    }
    else {
      log.info(`  API key expiration required: Disabled`)
    }

    if (orgData.enforce_hashed_api_keys) {
      log.info(`  🔒 Hashed API keys: ENABLED`)
    }
    else {
      log.info(`  Hashed API keys: Disabled`)
    }

    log.info('')

    // Display member summary
    const activeMembers = memberInfoList.filter(m => !m.is_tmp)
    const membersWithout2FA = activeMembers.filter(m => !m.has_2fa)

    log.info('Member Summary:')
    log.info(`  Total active members: ${activeMembers.length}`)
    log.info(`  Members with 2FA: ${activeMembers.length - membersWithout2FA.length}`)
    log.info(`  Members without 2FA: ${membersWithout2FA.length}`)

    if (hasPasswordPolicy) {
      const membersNonCompliant = activeMembers.filter(m => !m.password_policy_compliant)
      log.info(`  Password policy compliant: ${activeMembers.length - membersNonCompliant.length}`)
      log.info(`  Password policy non-compliant: ${membersNonCompliant.length}`)
    }

    log.info('')

    displayMembers(memberInfoList, { orgName: orgData.name, hasPasswordPolicy }, silent)
    outro('Done ✅')
  }

  return memberInfoList
}

export async function listMembers(orgId: string, options: OptionsBase) {
  await listMembersInternal(orgId, options, false)
}
