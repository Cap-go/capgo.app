interface TwoFactorGateOrg {
  'enforcing_2fa'?: boolean | null
  '2fa_has_access'?: boolean | null
}

// Hide the password check behind 2FA setup only while the org state says 2FA is still missing.
// When refreshing access after enrollment failed, the stored flag may be stale, so keep the
// password verification reachable instead of looping the member back to setup.
export function needs2FASetupFor(org: TwoFactorGateOrg | null | undefined, accessRefreshFailed: boolean): boolean {
  if (accessRefreshFailed)
    return false
  return org?.enforcing_2fa === true && org?.['2fa_has_access'] === false
}
