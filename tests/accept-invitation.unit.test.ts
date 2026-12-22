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

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: cloudlogMock,
  cloudlogErr: vi.fn(),
  serializeError: (error: unknown) => JSON.stringify(error),
}))

vi.mock('../supabase/functions/_backend/utils/organization_invitation_posthog.ts', () => ({
  captureOrganizationInvitationPosthogEvent: captureInvitationEventMock,
  sanitizeOrganizationInvitationFailureReason: (_error: unknown, fallback: string) => fallback,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
  withPgTransaction: async (pg: unknown, run: (client: unknown) => unknown) => run(pg),
}))

vi.mock('../supabase/functions/_backend/utils/gotrue_admin.ts', () => ({
  gotrueAdmin: gotrueAdminMock,
}))

vi.mock('../supabase/functions/_backend/utils/gotrue_auth.ts', () => ({
  gotrueAuth: gotrueAuthMock,
}))

vi.mock('../supabase/functions/_backend/utils/user_preferences.ts', () => ({
  syncUserPreferenceTags: vi.fn(),
}))

const { app } = await import('../supabase/functions/_backend/private/accept_invitation.ts')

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
  invitationCancelledAtRollback?: boolean
  adoptedElsewhere?: boolean
} = {}) {
  const acceptStatuses = options.acceptStatuses ?? ['OK']
  let callCount = 0
  const querySpy = vi.fn(async (query: string, _values?: readonly unknown[]) => {
    if (query.includes('accept_tmp_user_invitation')) {
      if (options.acceptError)
        throw options.acceptError
      const status = acceptStatuses[Math.min(callCount, acceptStatuses.length - 1)]
      callCount += 1
      return { rows: [{ accept_tmp_user_invitation: status }] }
    }
    if (query.includes('lock_rbac_orgs'))
      return { rows: [{ lock_rbac_orgs: null }], rowCount: 1 }
    if (query.includes('AS adopted'))
      return { rows: [{ adopted: options.adoptedElsewhere ?? false }] }
    if (query.includes('FROM public.users') && query.includes('FOR UPDATE') && !query.includes('tmp_users'))
      return { rows: [{ id: FUTURE_USER_ID }], rowCount: 1 }
    if (query.includes('DELETE FROM'))
      return { rows: [], rowCount: 1 }
    if (query.includes('FROM public.tmp_users')) {
      const isPendingLock = query.includes('future_uuid') && query.includes('FOR UPDATE')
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
})
