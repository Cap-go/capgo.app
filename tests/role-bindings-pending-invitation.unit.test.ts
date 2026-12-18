import { describe, expect, it } from 'vitest'
import { isPendingInvitationBinding } from '../supabase/functions/_backend/private/pending_invitation_binding.ts'

describe('PATCH /private/role_bindings pending invitation guard', () => {
  it.each([
    ['Pending invitation'],
    ['Invited via invite_user_to_org_rbac'],
  ])('rejects a role change on a %s binding', (reason) => {
    expect(isPendingInvitationBinding({ reason })).toBe(true)
  })

  it.each([
    [null],
    ['Accepted invitation'],
    ['direct write'],
  ])('allows a role change on a binding with reason %s', (reason) => {
    expect(isPendingInvitationBinding({ reason })).toBe(false)
  })
})
