const PENDING_INVITATION_REASONS = new Set(['Pending invitation', 'Invited via invite_user_to_org_rbac'])

// A pending invitation binding mirrors org_users.rbac_role_name, so its role only
// changes through the invitation role update that writes both records.
export function isPendingInvitationBinding(binding: { reason: string | null }): boolean {
  return binding.reason !== null && PENDING_INVITATION_REASONS.has(binding.reason)
}
