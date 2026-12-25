import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  captureInvitationEventMock,
  closeClientMock,
  cloudlogMock,
  createUserMock,
  deleteUserMock,
  gotrueAuthMock,
  getPgClientMock,
  signInMock,
  gotrueAdminMock,
} = vi.hoisted(() => ({
  captureInvitationEventMock: vi.fn(),
  closeClientMock: vi.fn(),
  cloudlogMock: vi.fn(),
  createUserMock: vi.fn(),
  deleteUserMock: vi.fn(),
  gotrueAuthMock: vi.fn(),
  getPgClientMock: vi.fn(),
  signInMock: vi.fn(),
  gotrueAdminMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: cloudlogMock,
  cloudlogErr: vi.fn(),
  serializeError: (error: unknown) => JSON.stringify(error),
}))

vi.mock('../backend/functions/_backend/utils/organization_invitation_posthog.ts', () => ({
  captureOrganizationInvitationPosthogEvent: captureInvitationEventMock,
  sanitizeOrganizationInvitationFailureReason: (_error: unknown, fallback: string) => fallback,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
  withPgTransaction: async (pg: unknown, run: (client: unknown) => unknown) => run(pg),
}))

vi.mock('../backend/functions/_backend/utils/gotrue_admin.ts', () => ({
  gotrueAdmin: gotrueAdminMock,
}))

vi.mock('../backend/functions/_backend/utils/gotrue_auth.ts', () => ({
  gotrueAuth: gotrueAuthMock,
}))

vi.mock('../backend/functions/_backend/utils/user_preferences.ts', () => ({
  syncUserPreferenceTags: vi.fn(),
}))

const { app } = await import('../backend/functions/_backend/private/accept_invitation.ts')

const FUTURE_USER_ID = '1311385a-996f-4a0c-a758-75377255692a'
const EXISTING_USER_ID = '550e8400-e29b-41d4-a716-446655440000'
const ORG_ID = 'a3d4cb0c-96df-4e65-bca4-b7e037a09017'

const invitation = {
  cancelled_at: null,
  email: 'invitee@example.com',
  first_name: 'Invited',
  future_uuid: FUTURE_USER_ID,
  id: 84,
  invite_magic_string: 'secret-invitation-token',
  last_name: 'User',
  org_id: ORG_ID,
  rbac_role_name: 'org_member',
}

function buildPgClient(options: {
  acceptError?: Error
  acceptStatuses?: string[]
  existingUserId?: string
  invitationConsumed?: boolean
  invitationGoneAtClaim?: boolean
  invitationCancelledAtRollback?: boolean
  adoptedElsewhere?: boolean
  rollbackState?: string
  rollbackLeaseStatus?: 'ACTIVE' | 'ADOPTED' | 'EXPIRED'
  claimedUserId?: string
  failingQuery?: string
} = {}) {
  const acceptStatuses = options.acceptStatuses ?? ['OK']
  let callCount = 0
  const querySpy = vi.fn(async (query: string, _values?: readonly unknown[]) => {
    if (options.failingQuery && query.includes(options.failingQuery))
      throw new Error('database unavailable')
    if (query.includes('accept_tmp_user_invitation')) {
      if (options.acceptError)
        throw options.acceptError
      const status = acceptStatuses[Math.min(callCount, acceptStatuses.length - 1)]
      callCount += 1
      return { rows: [{ accept_tmp_user_invitation: status }] }
    }
    if (query.includes('lock_rbac_orgs'))
      return { rows: [{ lock_rbac_orgs: null }], rowCount: 1 }
    if (query.includes('lock_invited_user_rollback'))
      return { rows: [{ lock_invited_user_rollback: options.rollbackState ?? 'NONE' }], rowCount: 1 }
    if (query.includes('mark_invited_user_rollback_pending'))
      return { rows: [{ mark_invited_user_rollback_pending: '44444444-4444-4444-8444-444444444444' }], rowCount: 1 }
    if (query.includes('check_invited_user_rollback_lease'))
      return { rows: [{ check_invited_user_rollback_lease: options.rollbackLeaseStatus ?? 'ACTIVE' }], rowCount: 1 }
    if (query.includes('clear_invited_user_rollback'))
      return { rows: [{ clear_invited_user_rollback: 'OK' }], rowCount: 1 }
    if (query.includes('AS adopted'))
      return { rows: [{ adopted: options.adoptedElsewhere ?? false }] }
    if (query.includes('FROM public.users') && query.includes('FOR UPDATE') && !query.includes('tmp_users'))
      return { rows: [{ id: FUTURE_USER_ID }], rowCount: 1 }
    if (query.includes('DELETE FROM'))
      return { rows: [], rowCount: 1 }
    if (query.includes('claimed.future_uuid AS user_id'))
      return { rows: options.invitationGoneAtClaim ? [] : [{ user_id: options.claimedUserId ?? FUTURE_USER_ID }], rowCount: options.invitationGoneAtClaim ? 0 : 1 }
    if (query.includes('FROM public.tmp_users')) {
      const isPendingLock = query.includes('FOR UPDATE')
      if (isPendingLock && options.invitationConsumed)
        return { rows: [] }
      if (isPendingLock && options.invitationCancelledAtRollback) {
        return {
          rows: [{
            ...invitation,
            cancelled_at: '2026-01-01T00:00:00.000Z',
          }],
        }
      }
      return { rows: [invitation] }
    }
    if (query.includes('FROM public.orgs'))
      return { rows: [{ id: ORG_ID, password_policy_config: null }] }
    if (query.includes('INSERT INTO public.users')) {
      return {
        rows: [{
          id: FUTURE_USER_ID,
          email: invitation.email,
          first_name: invitation.first_name,
          last_name: invitation.last_name,
          country: null,
          enable_notifications: true,
          opt_for_newsletters: false,
          created_via_invite: true,
        }],
      }
    }
    if (/FROM public\.users\s+\) reylo_query where \(reylo_query\."email" = \$1\)/.test(query))
      return { rows: options.existingUserId ? [{ id: options.existingUserId }] : [] }
    return { rows: [], rowCount: 0 }
  })
  return {
    ...mockPgClient(querySpy),
    querySpy,
  }
}

const adminClient = {
  createUser: createUserMock,
  deleteUser: deleteUserMock,
}

function acceptRequest(extraBody: Record<string, unknown> = {}, country?: string) {
  return app.request(new Request('http://localhost/', {
    body: JSON.stringify({
      magic_invite_string: invitation.invite_magic_string,
      opt_for_newsletters: false,
      password: 'Password1!',
      ...extraBody,
    }),
    headers: { 'Content-Type': 'application/json', ...(country ? { 'cf-ipcountry': country } : {}) },
    method: 'POST',
  }))
}

function signInAsExistingUser() {
  signInMock.mockResolvedValue({
    data: {
      session: { access_token: 'access-token', refresh_token: 'refresh-token' },
      user: { id: EXISTING_USER_ID },
    },
    error: null,
  })
}

describe('accept invitation logging', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    gotrueAdminMock.mockReturnValue(adminClient)
    getPgClientMock.mockResolvedValue(buildPgClient())
    gotrueAuthMock.mockReturnValue({})
    createUserMock.mockResolvedValue({
      data: null,
      error: { message: 'stop after validated log' },
    })
  })

  it('returns a password validation error when the provider rejects a locally valid password', async () => {
    createUserMock.mockResolvedValue({ data: { user: null }, error: { status: 422, code: 'weak_password', message: 'private detail' } })
    const response = await acceptRequest({ captchaToken: 'captcha-secret' })

    expect(response.status).toBe(400)
    expect(await response.text()).toBe('Password does not meet requirements')
    expect(captureInvitationEventMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      failureReason: 'account_creation_failed',
      creationError: { status: 422, code: 'weak_password' },
    }))
    expect(signInMock).not.toHaveBeenCalled()
  })

  it('explains a breached password without exposing the provider message', async () => {
    createUserMock.mockResolvedValue({ data: null, error: { status: 422, code: 'weak_password', reasons: ['pwned'], message: 'private detail' } })
    const response = await acceptRequest({ captchaToken: 'captcha-secret' })

    expect(response.status).toBe(400)
    expect(await response.text()).toBe('This password appeared in a data breach. Choose a different one.')
    expect(signInMock).not.toHaveBeenCalled()
  })

  it('distinguishes provider rejection from membership failure without tracking the message', async () => {
    createUserMock.mockResolvedValue({ data: { user: null }, error: { status: 422, code: 'validation_failed', message: 'private detail' } })
    const response = await acceptRequest({ captchaToken: 'captcha-secret' })
    expect(response.status).toBe(500)
    expect(captureInvitationEventMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'organization_membership_invitation_failed',
      failureReason: 'account_creation_failed',
      creationError: { status: 422, code: 'validation_failed' },
    }))
    expect(signInMock).not.toHaveBeenCalled()
  })

  it('redacts invitation bearer token from raw and validated body logs', async () => {
    const response = await acceptRequest({ captchaToken: 'captcha-secret' })

    expect(response.status).toBe(500)

    const rawBodyLog = cloudlogMock.mock.calls.find(([entry]) => entry.context === 'accept_invitation raw body')?.[0]
    const validatedBodyLog = cloudlogMock.mock.calls.find(([entry]) => entry.context === 'accept_invitation validated body')?.[0]

    expect(rawBodyLog?.rawBody).toEqual({ opt_for_newsletters: false })
    expect(validatedBodyLog?.body).toEqual({ opt_for_newsletters: false })
    const logs = JSON.stringify(cloudlogMock.mock.calls)
    expect(logs).not.toContain(invitation.invite_magic_string)
    expect(logs).not.toContain('Password1!')
    expect(logs).not.toContain('captcha-secret')
  })
})

describe('magic-link invitation acceptance telemetry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    captureInvitationEventMock.mockResolvedValue(true)
    gotrueAdminMock.mockReturnValue(adminClient)
    gotrueAuthMock.mockReturnValue({ signInWithPassword: signInMock })
    signInMock.mockResolvedValue({
      data: {
        session: { access_token: 'access-token', refresh_token: 'refresh-token' },
        user: { id: FUTURE_USER_ID },
      },
      error: null,
    })
  })

  it('emits created only after a new account membership is finalized', async () => {
    const pg = buildPgClient()
    getPgClientMock.mockResolvedValue(pg)
    createUserMock.mockResolvedValue({ data: { user: { id: FUTURE_USER_ID } }, error: null })

    const response = await acceptRequest({}, 'BR')

    expect(response.status).toBe(200)
    expect(pg.querySpy).toHaveBeenCalledWith(expect.stringContaining('country'), expect.arrayContaining(['BR']))
    expect(deleteUserMock).not.toHaveBeenCalled()
    expect(captureInvitationEventMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      accountState: 'created',
      event: 'organization_membership_invitation_accepted',
      flow: 'new_user_magic_link',
      invitationId: invitation.id,
      userId: FUTURE_USER_ID,
    }))
    expect(captureInvitationEventMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'organization_membership_invitation_failed',
    }))
  })

  it('accepts for an already-existing account and emits already_existed', async () => {
    getPgClientMock.mockResolvedValue(buildPgClient({ existingUserId: EXISTING_USER_ID }))
    signInAsExistingUser()

    const response = await acceptRequest()

    expect(response.status).toBe(200)
    expect(createUserMock).not.toHaveBeenCalled()
    expect(captureInvitationEventMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      accountState: 'already_existed',
      event: 'organization_membership_invitation_accepted',
      invitationId: invitation.id,
      userId: EXISTING_USER_ID,
    }))
    expect(captureInvitationEventMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'organization_membership_invitation_failed',
    }))
  })

  it('does not emit accepted again when the completed magic-link request is retried', async () => {
    getPgClientMock.mockResolvedValue(buildPgClient({ acceptStatuses: ['OK', 'NO_INVITE'], existingUserId: EXISTING_USER_ID }))
    signInAsExistingUser()

    const first = await acceptRequest()
    const retry = await acceptRequest()

    expect(first.status).toBe(200)
    expect(retry.status).toBe(404)
    expect(captureInvitationEventMock.mock.calls.filter(([, event]) => event.event === 'organization_membership_invitation_accepted')).toHaveLength(1)
  })

  it.each([
    ['INVITER_NOT_FOUND', 403, 'Invitation must be reissued before acceptance'],
    ['ALREADY_MEMBER', 409, 'already a member of this organization'],
    ['MEMBERSHIP_NOT_FINALIZED', 409, 'could not be finalized'],
    ['ROLE_NOT_FOUND', 500, 'Failed to resolve RBAC role'],
  ] as const)('maps accept_tmp_user_invitation status %s to HTTP %s', async (status, httpStatus, messageFragment) => {
    getPgClientMock.mockResolvedValue(buildPgClient({ acceptStatuses: [status], existingUserId: EXISTING_USER_ID }))
    signInAsExistingUser()

    const response = await acceptRequest()

    expect(response.status).toBe(httpStatus)
    const bodyText = await response.text()
    expect(bodyText).toContain(messageFragment)
  })

  it('maps privilege escalation errors to HTTP 403', async () => {
    getPgClientMock.mockResolvedValue(buildPgClient({
      acceptError: new Error('Admins cannot elevate privileges!'),
      existingUserId: EXISTING_USER_ID,
    }))
    signInAsExistingUser()

    const response = await acceptRequest()

    expect(response.status).toBe(403)
    expect(deleteUserMock).not.toHaveBeenCalled()
  })

  it('rolls back a newly created user when acceptance is rejected in Postgres', async () => {
    getPgClientMock.mockResolvedValue(buildPgClient({ acceptStatuses: ['INVITER_NOT_FOUND'] }))
    createUserMock.mockResolvedValue({ data: { user: { id: FUTURE_USER_ID } }, error: null })

    const response = await acceptRequest()

    expect(response.status).toBe(403)
    expect(deleteUserMock).toHaveBeenCalledWith(FUTURE_USER_ID)
  })

  it('rolls back a newly created user when the invitation was cancelled before rollback', async () => {
    const pg = buildPgClient({ acceptStatuses: ['INVITER_NOT_FOUND'], invitationCancelledAtRollback: true })
    getPgClientMock.mockResolvedValue(pg)
    createUserMock.mockResolvedValue({ data: { user: { id: FUTURE_USER_ID } }, error: null })

    const response = await acceptRequest()

    expect(response.status).toBe(403)
    expect(deleteUserMock).toHaveBeenCalledWith(FUTURE_USER_ID)
    const statements = pg.querySpy.mock.calls.map(([query]) => query)
    expect(statements.some(query => query.includes('FROM public.tmp_users') && query.includes('FOR UPDATE'))).toBe(true)
    expect(statements.some(query => query.includes('DELETE FROM'))).toBe(true)
  })

  it('keeps an account whose invitation was consumed by a retry when the first request is rejected', async () => {
    const pg = buildPgClient({ acceptStatuses: ['INVITER_NOT_FOUND'], invitationConsumed: true })
    getPgClientMock.mockResolvedValue(pg)
    createUserMock.mockResolvedValue({ data: { user: { id: FUTURE_USER_ID } }, error: null })

    const response = await acceptRequest()

    expect(response.status).toBe(403)
    expect(deleteUserMock).not.toHaveBeenCalled()
    const statements = pg.querySpy.mock.calls.map(([query]) => query)
    expect(statements.some(query => query.includes('FOR UPDATE'))).toBe(true)
    expect(statements.some(query => query.includes('DELETE FROM'))).toBe(false)
  })

  it('keeps an account adopted by another organization when this invitation is still pending', async () => {
    const pg = buildPgClient({ acceptStatuses: ['INVITER_NOT_FOUND'], adoptedElsewhere: true })
    getPgClientMock.mockResolvedValue(pg)
    createUserMock.mockResolvedValue({ data: { user: { id: FUTURE_USER_ID } }, error: null })

    const response = await acceptRequest()

    expect(response.status).toBe(403)
    expect(deleteUserMock).not.toHaveBeenCalled()
    const statements = pg.querySpy.mock.calls.map(([query]) => query)
    const lockIndex = statements.findIndex(query => /FROM public\.users\s+WHERE id = \$1\s+FOR UPDATE/.test(query))
    const adoptedIndex = statements.findIndex(query => query.includes('AS adopted'))
    expect(lockIndex).toBeGreaterThanOrEqual(0)
    expect(adoptedIndex).toBeGreaterThan(lockIndex)
    expect(statements.some(query => query.includes('DELETE FROM'))).toBe(false)
  })

  it('emits failed and never accepted when existing-account authentication fails', async () => {
    getPgClientMock.mockResolvedValue(buildPgClient({ existingUserId: EXISTING_USER_ID }))
    signInMock.mockResolvedValue({ data: { session: null, user: null }, error: { message: 'Invalid credentials' } })

    const response = await acceptRequest()

    expect(response.status).toBe(400)
    expect(captureInvitationEventMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'organization_membership_invitation_failed',
      failureReason: 'acceptance_failed',
      userId: EXISTING_USER_ID,
    }))
    expect(captureInvitationEventMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'organization_membership_invitation_accepted',
    }))
  })
  it('blocks concurrent invite adoption while rollbackCreatedUser GoTrue deletion is in flight', async () => {
    const authUsers = new Set<string>()
    const publicUsers = new Set<string>()
    const orgMemberships = new Set<string>()
    const pendingRollbacks = new Map<string, string>()
    let invitationPending = true

    let signalDeleteStarted!: () => void
    const deleteStarted = new Promise<void>((resolve) => {
      signalDeleteStarted = resolve
    })
    let releaseDelete!: () => void
    const deleteCanFinish = new Promise<void>((resolve) => {
      releaseDelete = resolve
    })

    const sharedQuerySpy = vi.fn(async (query: string, values?: readonly unknown[]) => {
      if (query.includes('lock_rbac_orgs'))
        return { rows: [{ lock_rbac_orgs: null }], rowCount: 1 }
      if (query.includes('lock_invited_user_rollback')) {
        const userId = String(values?.[0] ?? '')
        return {
          rows: [{ lock_invited_user_rollback: pendingRollbacks.has(userId) ? 'PENDING' : 'NONE' }],
          rowCount: 1,
        }
      }
      if (query.includes('mark_invited_user_rollback_pending')) {
        const userId = String(values?.[0] ?? '')
        pendingRollbacks.set(userId, '44444444-4444-4444-8444-444444444444')
        return { rows: [{ mark_invited_user_rollback_pending: '44444444-4444-4444-8444-444444444444' }], rowCount: 1 }
      }
      if (query.includes('check_invited_user_rollback_lease')) {
        const userId = String(values?.[0] ?? '')
        const leaseToken = String(values?.[1] ?? '')
        const active = pendingRollbacks.get(userId) === leaseToken
        return { rows: [{ check_invited_user_rollback_lease: active ? 'ACTIVE' : 'EXPIRED' }], rowCount: 1 }
      }
      if (query.includes('clear_invited_user_rollback')) {
        const userId = String(values?.[0] ?? '')
        const leaseToken = String(values?.[1] ?? '')
        if (pendingRollbacks.get(userId) === leaseToken)
          pendingRollbacks.delete(userId)
        return { rows: [{ clear_invited_user_rollback: 'OK' }], rowCount: 1 }
      }
      if (query.includes('accept_tmp_user_invitation')) {
        const userId = String(values?.[1] ?? '')
        if (pendingRollbacks.has(userId))
          return { rows: [{ accept_tmp_user_invitation: 'USER_ROLLBACK_IN_PROGRESS' }] }
        if (!invitationPending)
          return { rows: [{ accept_tmp_user_invitation: 'NO_INVITE' }] }
        if (!publicUsers.has(userId))
          return { rows: [{ accept_tmp_user_invitation: 'NO_USER' }] }
        orgMemberships.add(userId)
        invitationPending = false
        return { rows: [{ accept_tmp_user_invitation: 'OK' }] }
      }
      if (query.includes('AS adopted')) {
        const userId = String(values?.[0] ?? '')
        return { rows: [{ adopted: publicUsers.has(userId) && orgMemberships.has(userId) }] }
      }
      if (query.includes('FROM public.users') && query.includes('FOR UPDATE') && !query.includes('tmp_users')) {
        const userId = String(values?.[0] ?? '')
        return { rows: publicUsers.has(userId) ? [{ id: userId }] : [], rowCount: publicUsers.has(userId) ? 1 : 0 }
      }
      if (query.includes('DELETE FROM public.users')) {
        const userId = String(values?.[0] ?? '')
        publicUsers.delete(userId)
        return { rows: [], rowCount: 1 }
      }
      if (query.includes('DELETE FROM public.org_users')) {
        const userId = String(values?.[0] ?? '')
        orgMemberships.delete(userId)
        return { rows: [], rowCount: 1 }
      }
      if (query.includes('DELETE FROM'))
        return { rows: [], rowCount: 1 }
      if (query.includes('claimed.future_uuid AS user_id'))
        return { rows: [{ user_id: FUTURE_USER_ID }], rowCount: 1 }
      if (query.includes('FROM public.tmp_users'))
        return { rows: invitationPending ? [invitation] : [] }
      if (query.includes('FROM public.orgs'))
        return { rows: [{ id: ORG_ID, password_policy_config: null }] }
      if (query.includes('INSERT INTO public.users')) {
        const userId = String(values?.[0] ?? FUTURE_USER_ID)
        publicUsers.add(userId)
        return {
          rows: [{
            id: userId,
            email: invitation.email,
            first_name: invitation.first_name,
            last_name: invitation.last_name,
            country: null,
            enable_notifications: true,
            opt_for_newsletters: false,
            created_via_invite: true,
          }],
        }
      }
      if (/FROM public\.users\s+\) reylo_query where \(reylo_query\."email" = \$1\)/.test(query))
        return { rows: publicUsers.has(FUTURE_USER_ID) ? [{ id: FUTURE_USER_ID }] : [] }
      if (/FROM public\.users\s+\) reylo_query where \(reylo_query\."id" = \$1\)/.test(query)) {
        const userId = String(values?.[0] ?? '')
        return { rows: publicUsers.has(userId) ? [{ id: userId }] : [] }
      }
      return { rows: [], rowCount: 0 }
    })

    getPgClientMock.mockImplementation(async () => mockPgClient(sharedQuerySpy))

    createUserMock.mockImplementation(async ({ id }: { id: string }) => {
      if (authUsers.has(id)) {
        return {
          data: { user: null },
          error: { status: 422, code: 'user_already_exists', message: 'User already registered' },
        }
      }
      authUsers.add(id)
      return { data: { user: { id } }, error: null }
    })

    deleteUserMock.mockImplementation(async (userId: string) => {
      signalDeleteStarted()
      await deleteCanFinish
      // Simulate GoTrue deleting auth.users (and cascading public.users/org_users if adopted).
      authUsers.delete(userId)
      publicUsers.delete(userId)
      orgMemberships.delete(userId)
      return { error: null }
    })

    let signInAttempt = 0
    signInMock.mockImplementation(async () => {
      signInAttempt += 1
      if (signInAttempt === 1) {
        // Request A fails sign-in and triggers rollbackCreatedUser.
        return { data: { session: null, user: null }, error: { message: 'Temporary sign-in failure' } }
      }
      // Request B (concurrent retry) and Request C (post-cleanup retry) succeed at sign-in.
      return {
        data: {
          session: { access_token: 'access-token', refresh_token: 'refresh-token' },
          user: { id: FUTURE_USER_ID },
        },
        error: null,
      }
    })

    const requestA = acceptRequest()
    await deleteStarted

    // Window between SQL commit and GoTrue deleteUser completion:
    // public.users is already gone while auth.users still exists in GoTrue.
    expect(publicUsers.has(FUTURE_USER_ID)).toBe(false)
    expect(authUsers.has(FUTURE_USER_ID)).toBe(true)

    // Concurrent retry arrives before deleteUser completes and must not adopt the doomed account.
    const responseB = await acceptRequest()
    expect(responseB.status).toBe(409)
    await expect(responseB.text()).resolves.toContain('Account setup is still being cleaned up')
    expect(publicUsers.has(FUTURE_USER_ID)).toBe(false)
    expect(orgMemberships.has(FUTURE_USER_ID)).toBe(false)
    expect(invitationPending).toBe(true)
    expect(captureInvitationEventMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'organization_membership_invitation_accepted',
    }))

    // Let Request A's GoTrue delete finish and cascade the tombstone.
    releaseDelete()
    const responseA = await requestA
    expect(responseA.status).toBe(400)
    expect(authUsers.has(FUTURE_USER_ID)).toBe(false)
    expect(pendingRollbacks.has(FUTURE_USER_ID)).toBe(false)

    // A fresh retry after GoTrue deletion completes succeeds cleanly.
    const responseC = await acceptRequest()
    expect(responseC.status).toBe(200)
    expect(authUsers.has(FUTURE_USER_ID)).toBe(true)
    expect(publicUsers.has(FUTURE_USER_ID)).toBe(true)
    expect(orgMemberships.has(FUTURE_USER_ID)).toBe(true)
    expect(invitationPending).toBe(false)
  })

  it('rejects existing-user invitation acceptance with 409 when rollback is in progress', async () => {
    getPgClientMock.mockResolvedValue(buildPgClient({
      acceptStatuses: ['USER_ROLLBACK_IN_PROGRESS'],
      existingUserId: EXISTING_USER_ID,
    }))
    signInAsExistingUser()

    const response = await acceptRequest()

    expect(response.status).toBe(409)
    await expect(response.text()).resolves.toContain('Account setup is still being cleaned up')
    expect(captureInvitationEventMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'organization_membership_invitation_accepted',
    }))
  })

  it('grants stale rollback cleanup lease to only one concurrent retry and prevents duplicate deletion', async () => {
    let staleClaimed = false
    const querySpy = vi.fn(async (query: string, values?: readonly unknown[]) => {
      if (query.includes('lock_invited_user_rollback')) {
        const claimStale = Boolean(values?.[1])
        if (claimStale && !staleClaimed) {
          staleClaimed = true
          return { rows: [{ lock_invited_user_rollback: 'CLAIMED:44444444-4444-4444-8444-444444444444' }], rowCount: 1 }
        }
        return { rows: [{ lock_invited_user_rollback: 'PENDING' }], rowCount: 1 }
      }
      if (query.includes('check_invited_user_rollback_lease'))
        return { rows: [{ check_invited_user_rollback_lease: 'ACTIVE' }], rowCount: 1 }
      if (query.includes('clear_invited_user_rollback'))
        return { rows: [{ clear_invited_user_rollback: 'OK' }], rowCount: 1 }
      if (query.includes('claimed.future_uuid AS user_id'))
        return { rows: [{ user_id: FUTURE_USER_ID }], rowCount: 1 }
      if (query.includes('FROM public.tmp_users'))
        return { rows: [invitation] }
      if (query.includes('FROM public.orgs'))
        return { rows: [{ id: ORG_ID, password_policy_config: null }] }
      return { rows: [], rowCount: 0 }
    })

    getPgClientMock.mockImplementation(async () => mockPgClient(querySpy))
    createUserMock.mockResolvedValue({
      data: { user: null },
      error: { status: 422, code: 'user_already_exists', message: 'User already registered' },
    })
    signInMock.mockResolvedValue({
      data: {
        session: { access_token: 'access-token', refresh_token: 'refresh-token' },
        user: { id: FUTURE_USER_ID },
      },
      error: null,
    })

    const [responseA, responseB] = await Promise.all([acceptRequest(), acceptRequest()])

    expect(responseA.status).toBe(409)
    expect(responseB.status).toBe(409)
    expect(deleteUserMock).toHaveBeenCalledTimes(1)
    expect(deleteUserMock).toHaveBeenCalledWith(FUTURE_USER_ID)
  })

  it('skips GoTrue deletion when the rollback cleanup lease is expired before deleteUser', async () => {
    getPgClientMock.mockResolvedValue(buildPgClient({
      rollbackLeaseStatus: 'EXPIRED',
      rollbackState: 'CLAIMED:44444444-4444-4444-8444-444444444444',
    }))
    createUserMock.mockResolvedValue({
      data: { user: null },
      error: { status: 422, code: 'user_already_exists', message: 'User already registered' },
    })
    signInMock.mockResolvedValue({
      data: {
        session: { access_token: 'access-token', refresh_token: 'refresh-token' },
        user: { id: FUTURE_USER_ID },
      },
      error: null,
    })

    const response = await acceptRequest()

    expect(response.status).toBe(409)
    expect(deleteUserMock).not.toHaveBeenCalled()
  })

  it('keeps the account of a later retry when a delayed cleaner deletes after losing its lease', async () => {
    const NEXT_USER_ID = '7a1f0c52-3a55-4a51-9f0e-0c7f6c1d2e3f'
    const authUsers = new Set<string>()
    const publicUsers = new Set<string>()
    const orgMemberships = new Set<string>()
    const leases = new Map<string, { expired: boolean, token: string }>()
    // Request B also claims an ID, but GoTrue rejects its createUser: the email is taken.
    const futureUserIds = [FUTURE_USER_ID, '0b9d6a44-6c1e-4d0b-8a57-3f1f5b0c9e21', NEXT_USER_ID]
    let leaseCount = 0
    let invitationPending = true
    const newLease = (userId: string) => {
      leaseCount += 1
      const token = `44444444-4444-4444-8444-${String(leaseCount).padStart(12, '0')}`
      leases.set(userId, { expired: false, token })
      return token
    }
    const deleteAccount = (userId: string) => {
      // public.users.id references the GoTrue user with ON DELETE CASCADE.
      authUsers.delete(userId)
      publicUsers.delete(userId)
      orgMemberships.delete(userId)
    }

    const querySpy = vi.fn(async (query: string, values?: readonly unknown[]) => {
      const userId = String(values?.[0] ?? '')
      if (query.includes('lock_rbac_orgs'))
        return { rows: [{ lock_rbac_orgs: null }], rowCount: 1 }
      if (query.includes('lock_invited_user_rollback')) {
        const lease = leases.get(userId)
        let state = lease ? 'PENDING' : 'NONE'
        if (lease?.expired && values?.[1])
          state = `CLAIMED:${newLease(userId)}`
        return { rows: [{ lock_invited_user_rollback: state }], rowCount: 1 }
      }
      if (query.includes('mark_invited_user_rollback_pending'))
        return { rows: [{ mark_invited_user_rollback_pending: newLease(userId) }], rowCount: 1 }
      if (query.includes('check_invited_user_rollback_lease')) {
        const lease = leases.get(userId)
        const active = lease?.token === values?.[1] && !lease?.expired
        return { rows: [{ check_invited_user_rollback_lease: active ? 'ACTIVE' : 'EXPIRED' }], rowCount: 1 }
      }
      if (query.includes('clear_invited_user_rollback')) {
        if (leases.get(userId)?.token === values?.[1])
          leases.delete(userId)
        return { rows: [{ clear_invited_user_rollback: 'OK' }], rowCount: 1 }
      }
      if (query.includes('accept_tmp_user_invitation')) {
        const acceptedUserId = String(values?.[1] ?? '')
        if (leases.has(acceptedUserId))
          return { rows: [{ accept_tmp_user_invitation: 'USER_ROLLBACK_IN_PROGRESS' }] }
        orgMemberships.add(acceptedUserId)
        invitationPending = false
        return { rows: [{ accept_tmp_user_invitation: 'OK' }] }
      }
      if (query.includes('AS adopted'))
        return { rows: [{ adopted: orgMemberships.has(userId) }] }
      if (query.includes('claimed.future_uuid AS user_id'))
        return { rows: [{ user_id: futureUserIds.shift() }], rowCount: 1 }
      if (query.includes('DELETE FROM public.users')) {
        publicUsers.delete(userId)
        return { rows: [], rowCount: 1 }
      }
      // Always the original future_uuid, like a read served from the Hyperdrive cache.
      if (query.includes('FROM public.tmp_users'))
        return { rows: invitationPending ? [invitation] : [] }
      if (query.includes('FROM public.orgs'))
        return { rows: [{ id: ORG_ID, password_policy_config: null }] }
      if (query.includes('INSERT INTO public.users')) {
        publicUsers.add(userId)
        return {
          rows: [{
            id: userId,
            email: invitation.email,
            first_name: invitation.first_name,
            last_name: invitation.last_name,
            country: null,
            enable_notifications: true,
            opt_for_newsletters: false,
            created_via_invite: true,
          }],
        }
      }
      return { rows: [], rowCount: 0 }
    })
    getPgClientMock.mockImplementation(async () => mockPgClient(querySpy))

    // GoTrue keeps one account per email, whatever ID the request asks for.
    createUserMock.mockImplementation(async ({ id }: { id: string }) => {
      if (authUsers.size > 0) {
        return {
          data: { user: null },
          error: { status: 422, code: 'email_exists', message: 'User already registered' },
        }
      }
      authUsers.add(id)
      return { data: { user: { id } }, error: null }
    })
    signInMock.mockImplementation(async () => ({
      data: {
        session: { access_token: 'access-token', refresh_token: 'refresh-token' },
        user: { id: [...authUsers][0] },
      },
      error: null,
    }))
    signInMock.mockImplementationOnce(async () => ({
      data: { session: null, user: null },
      error: { message: 'Temporary sign-in failure' },
    }))

    let signalDeleteStarted!: () => void
    const deleteStarted = new Promise<void>((resolve) => {
      signalDeleteStarted = resolve
    })
    let releaseDelayedDelete!: () => void
    const delayedDelete = new Promise<void>((resolve) => {
      releaseDelayedDelete = resolve
    })
    deleteUserMock.mockImplementation(async (userId: string) => {
      deleteAccount(userId)
      return { error: null }
    })
    deleteUserMock.mockImplementationOnce(async (userId: string) => {
      signalDeleteStarted()
      await delayedDelete
      deleteAccount(userId)
      return { error: null }
    })

    // Request A passes the lease check, then its deletion stalls until the lease expires.
    const requestA = acceptRequest()
    await Promise.race([deleteStarted, requestA])
    expect(deleteUserMock).toHaveBeenCalledTimes(1)
    leases.get(FUTURE_USER_ID)!.expired = true

    // Request B takes over the stale rollback, deletes the account and clears the tombstone.
    const responseB = await acceptRequest()
    expect(responseB.status).toBe(409)
    expect(authUsers.size).toBe(0)
    expect(leases.size).toBe(0)

    // Request C creates and adopts a new account from the same invitation.
    const responseC = await acceptRequest()
    expect(responseC.status).toBe(200)

    // Request A resumes last. Its deletion must not reach the account of Request C.
    releaseDelayedDelete()
    expect((await requestA).status).toBe(400)
    expect(deleteUserMock.mock.calls).toEqual([[FUTURE_USER_ID], [FUTURE_USER_ID]])
    expect([...authUsers]).toEqual([NEXT_USER_ID])
    expect([...publicUsers]).toEqual([NEXT_USER_ID])
    expect([...orgMemberships]).toEqual([NEXT_USER_ID])
  })

  it('does not create an account when the invitation is gone before a user ID is claimed', async () => {
    getPgClientMock.mockResolvedValue(buildPgClient({ invitationGoneAtClaim: true }))

    const response = await acceptRequest()

    expect(response.status).toBe(404)
    expect(createUserMock).not.toHaveBeenCalled()
  })

  it('keeps the account when the lease check finds that a login recreated public.users', async () => {
    const pg = buildPgClient({ acceptStatuses: ['INVITER_NOT_FOUND'], rollbackLeaseStatus: 'ADOPTED' })
    getPgClientMock.mockResolvedValue(pg)
    createUserMock.mockResolvedValue({ data: { user: { id: FUTURE_USER_ID } }, error: null })

    const response = await acceptRequest()

    expect(response.status).toBe(403)
    expect(pg.querySpy.mock.calls.some(([query]) => query.includes('check_invited_user_rollback_lease'))).toBe(true)
    expect(deleteUserMock).not.toHaveBeenCalled()
  })

  it.each([
    ['claim', 'mark_invited_user_rollback_pending'],
    ['lease check', 'check_invited_user_rollback_lease'],
    ['tombstone clear', 'clear_invited_user_rollback'],
  ])('logs a failed rollback %s without changing the response', async (step, failingQuery) => {
    getPgClientMock.mockResolvedValue(buildPgClient({ acceptStatuses: ['INVITER_NOT_FOUND'], failingQuery }))
    createUserMock.mockResolvedValue({ data: { user: { id: FUTURE_USER_ID } }, error: null })
    deleteUserMock.mockResolvedValue({ error: null })

    const response = await acceptRequest()

    expect(response.status).toBe(403)
    expect(cloudlogMock).toHaveBeenCalledWith(expect.objectContaining({
      message: `accept_invitation rollback: ${step} failed`,
      userId: FUTURE_USER_ID,
    }))
  })

  it.each([
    ['throws', () => Promise.reject(new Error('GoTrue unavailable'))],
    ['returns an error', () => Promise.resolve({ error: { status: 500, message: 'GoTrue unavailable' } })],
  ])('logs the GoTrue deletion and keeps the tombstone when deleteUser %s', async (_case, deleteUser) => {
    const pg = buildPgClient({ acceptStatuses: ['INVITER_NOT_FOUND'] })
    getPgClientMock.mockResolvedValue(pg)
    createUserMock.mockResolvedValue({ data: { user: { id: FUTURE_USER_ID } }, error: null })
    deleteUserMock.mockImplementation(deleteUser)

    const response = await acceptRequest()

    expect(response.status).toBe(403)
    expect(cloudlogMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'accept_invitation rollback: GoTrue deleteUser failed',
      userId: FUTURE_USER_ID,
    }))
    expect(pg.querySpy.mock.calls.some(([query]) => query.includes('clear_invited_user_rollback'))).toBe(false)
  })

  it('reports the claimed user ID when account creation fails', async () => {
    const claimedUserId = '7a1f0c52-3a55-4a51-9f0e-0c7f6c1d2e3f'
    getPgClientMock.mockResolvedValue(buildPgClient({ claimedUserId }))
    createUserMock.mockResolvedValue({ data: { user: null }, error: { status: 500, code: 'unexpected_failure', message: 'failed' } })

    const response = await acceptRequest()

    expect(response.status).toBe(500)
    expect(captureInvitationEventMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'organization_membership_invitation_failed',
      userId: claimedUserId,
    }))
  })
})
