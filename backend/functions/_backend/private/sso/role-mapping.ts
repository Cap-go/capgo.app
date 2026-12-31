import { z } from 'zod'

// Each SAML attribute used by the mapping is captured by Supabase Auth under
// its own attribute_mapping key. Unknown keys land in
// identity_data.custom_claims, refreshed on every SAML login. Keys are derived
// from the attribute name (a URI for most IdPs) so they stay stable and
// limited to [a-z0-9_].
export const SSO_ATTRIBUTE_CLAIM_PREFIX = 'capgo_attr_'

export function ssoAttributeClaimKey(attribute: string): string {
  let hash = 5381
  for (const char of attribute)
    hash = ((hash * 33) ^ char.codePointAt(0)!) >>> 0
  return `${SSO_ATTRIBUTE_CLAIM_PREFIX}${hash.toString(16)}`
}

// Ordered from least to most privileged: when several rules match, the
// highest role wins.
export const SSO_MAPPABLE_ORG_ROLES = ['org_member', 'org_billing_admin', 'org_admin', 'org_super_admin'] as const
export const SSO_MAPPABLE_APP_ROLES = ['app_reader', 'app_uploader', 'app_developer', 'app_admin'] as const
export type SsoOrgRole = typeof SSO_MAPPABLE_ORG_ROLES[number]
export type SsoAppRole = typeof SSO_MAPPABLE_APP_ROLES[number]

const orgRoleSchema = z.enum(SSO_MAPPABLE_ORG_ROLES)

export const roleMappingSchema = z.object({
  rules: z.array(z.object({
    attribute: z.string().trim().min(1).max(256),
    value: z.string().trim().min(1).max(256),
    org_role: orgRoleSchema.nullable().default(null),
    apps: z.array(z.object({
      app_id: z.uuid(),
      role: z.enum(SSO_MAPPABLE_APP_ROLES),
    })).max(100).default([]),
    group_id: z.uuid().nullable().default(null),
  }).refine(rule => rule.org_role !== null || rule.apps.length > 0 || rule.group_id !== null, {
    message: 'Each rule must grant an org role, an app role or a group',
  })).max(100),
  // Org role when no matching rule grants one; null = no access.
  default_role: orgRoleSchema.nullable(),
})

export type SsoRoleMapping = z.infer<typeof roleMappingSchema>

export interface SsoAccess {
  orgRole: SsoOrgRole | null
  // app uuid -> role, for the apps the user matches.
  appRoles: Record<string, SsoAppRole>
  groupIds: string[]
  // Every app and group referenced by the mapping: the user's bindings and
  // memberships on them are owned by SSO and removed when they stop matching.
  managedAppIds: string[]
  managedGroupIds: string[]
}

export function parseStoredRoleMapping(value: unknown): SsoRoleMapping | null {
  if (value === null || value === undefined)
    return null
  const parsed = roleMappingSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function mappedAttributes(mapping: SsoRoleMapping): string[] {
  return [...new Set(mapping.rules.map(rule => rule.attribute))]
}

// attribute name -> values sent by the IdP on the last login.
export function readAttributeValues(identityData: unknown, attributes: string[]): Record<string, string[]> {
  const customClaims = (identityData as { custom_claims?: Record<string, unknown> } | null)?.custom_claims
  return Object.fromEntries(attributes.map((attribute) => {
    const raw = customClaims?.[ssoAttributeClaimKey(attribute)]
    const values = (Array.isArray(raw) ? raw : [raw])
      .filter((value): value is string => typeof value === 'string')
      .map(value => value.trim())
      .filter(Boolean)
    return [attribute, values]
  }))
}

const ORG_ROLE_RANK = new Map<SsoOrgRole, number>(SSO_MAPPABLE_ORG_ROLES.map((role, index) => [role, index]))
const APP_ROLE_RANK = new Map<SsoAppRole, number>(SSO_MAPPABLE_APP_ROLES.map((role, index) => [role, index]))

// The user gets the highest org role and, per app, the highest app role
// granted by any matching rule. Without an org role there is no org access,
// so no app role or group either.
export function resolveSsoAccess(mapping: SsoRoleMapping, valuesByAttribute: Record<string, string[]>): SsoAccess {
  let matchedOrgRole: SsoOrgRole | null = null
  const managedAppIdSet = new Set<string>()
  const managedGroupIdSet = new Set<string>()
  const matchedGroupIdSet = new Set<string>()
  const highestRoleByApp = new Map<string, SsoAppRole>()
  const valueSets = new Map<string, Set<string>>()

  for (const rule of mapping.rules) {
    for (const app of rule.apps)
      managedAppIdSet.add(app.app_id)
    if (rule.group_id !== null)
      managedGroupIdSet.add(rule.group_id)

    const rawValues = Object.hasOwn(valuesByAttribute, rule.attribute) ? valuesByAttribute[rule.attribute] : undefined
    if (!rawValues || rawValues.length === 0)
      continue
    let valueSet = valueSets.get(rule.attribute)
    if (!valueSet) {
      valueSet = new Set(rawValues)
      valueSets.set(rule.attribute, valueSet)
    }
    if (!valueSet.has(rule.value))
      continue

    if (
      rule.org_role !== null
      && (matchedOrgRole === null || (ORG_ROLE_RANK.get(rule.org_role) ?? -1) > (ORG_ROLE_RANK.get(matchedOrgRole) ?? -1))
    ) {
      matchedOrgRole = rule.org_role
    }

    if (rule.group_id !== null)
      matchedGroupIdSet.add(rule.group_id)

    for (const app of rule.apps) {
      const current = highestRoleByApp.get(app.app_id)
      if (current === undefined || (APP_ROLE_RANK.get(app.role) ?? -1) > (APP_ROLE_RANK.get(current) ?? -1))
        highestRoleByApp.set(app.app_id, app.role)
    }
  }

  const orgRole = matchedOrgRole ?? mapping.default_role
  const managedAppIds = [...managedAppIdSet]
  const managedGroupIds = [...managedGroupIdSet]
  if (orgRole === null)
    return { orgRole, appRoles: {}, groupIds: [], managedAppIds, managedGroupIds }

  const appRoles: Record<string, SsoAppRole> = {}
  for (const appId of managedAppIds) {
    const role = highestRoleByApp.get(appId)
    if (role !== undefined)
      appRoles[appId] = role
  }
  return { orgRole, appRoles, groupIds: [...matchedGroupIdSet], managedAppIds, managedGroupIds }
}
