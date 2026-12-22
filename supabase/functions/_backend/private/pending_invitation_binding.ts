const PENDING_INVITATION_REASONS = new Set(['Pending invitation', 'Invited via invite_user_to_org_rbac'])

// A pending invitation binding mirrors org_users.rbac_role_name, so its role only
// changes through the invitation role update that writes both records.
export function isPendingInvitationBinding(binding: {
  reason: string | null
  principal_type?: string | null
  scope_type?: string | null
}): boolean {
  if (binding.principal_type && binding.principal_type !== 'user')
    return false
  if (binding.scope_type && binding.scope_type !== 'org')
    return false
  return binding.reason !== null && PENDING_INVITATION_REASONS.has(binding.reason)
}
