import { describe, expect, it } from 'vitest'

import {
  mappedAttributes,
  parseStoredRoleMapping,
  readAttributeValues,
  resolveSsoAccess,
  roleMappingSchema,
  SSO_MAPPABLE_APP_ROLES,
  SSO_MAPPABLE_ORG_ROLES,
  ssoAttributeClaimKey,
} from '../backend/functions/_backend/private/sso/role-mapping.ts'
import type { SsoAccess, SsoAppRole, SsoOrgRole, SsoRoleMapping } from '../backend/functions/_backend/private/sso/role-mapping.ts'

const ADMINS_GROUP = '00000000-0000-4000-8000-000000000001'
const APP_A = '00000000-0000-4000-8000-00000000000a'
const APP_B = '00000000-0000-4000-8000-00000000000b'

// Two IdP attributes, as sent by e.g. KeyHub: a role and a list of groups.
const mapping = roleMappingSchema.parse({
  rules: [
    { attribute: 'groups', value: 'team-a', org_role: 'org_member', apps: [{ app_id: APP_A, role: 'app_developer' }] },
    { attribute: 'role', value: 'lead', apps: [{ app_id: APP_A, role: 'app_admin' }] },
    { attribute: 'groups', value: 'team-b', org_role: 'org_member', apps: [{ app_id: APP_B, role: 'app_admin' }] },
    { attribute: 'role', value: 'admin', org_role: 'org_admin', group_id: ADMINS_GROUP },
  ],
  default_role: null,
})

describe('resolveSsoAccess', () => {
  it('scopes app roles to the apps of the matching rules', () => {
    const access = resolveSsoAccess(mapping, { groups: ['team-a'] })
    expect(access.orgRole).toBe('org_member')
    expect(access.appRoles).toEqual({ [APP_A]: 'app_developer' })
    expect(access.managedAppIds).toEqual([APP_A, APP_B])
  })

  it('combines rules on different attributes and keeps the highest roles', () => {
    const access = resolveSsoAccess(mapping, { groups: ['team-a', 'team-b'], role: ['lead', 'admin'] })
    expect(access.orgRole).toBe('org_admin')
    expect(access.appRoles).toEqual({ [APP_A]: 'app_admin', [APP_B]: 'app_admin' })
    expect(access.groupIds).toEqual([ADMINS_GROUP])
  })

  it('only matches a value on the attribute of the rule', () => {
    expect(resolveSsoAccess(mapping, { role: ['team-a'] }).orgRole).toBeNull()
  })

  it('denies access when nothing grants an org role and default_role is null', () => {
    expect(resolveSsoAccess(mapping, { role: ['lead'] })).toMatchObject({ orgRole: null, appRoles: {}, groupIds: [] })
    expect(resolveSsoAccess(mapping, {})).toMatchObject({ orgRole: null })
  })

  it('falls back to default_role and still applies app roles', () => {
    const access = resolveSsoAccess({ ...mapping, default_role: 'org_member' }, { role: ['lead'] })
    expect(access.orgRole).toBe('org_member')
    expect(access.appRoles).toEqual({ [APP_A]: 'app_admin' })
  })

  it('preserves managedAppIds key order and highest app role when matching rules appear out of order', () => {
    const APP_C = '00000000-0000-4000-8000-00000000000c'
    const orderedMapping = roleMappingSchema.parse({
      rules: [
        // Non-matching rule defines APP_A first in managedAppIds.
        { attribute: 'groups', value: 'other', apps: [{ app_id: APP_A, role: 'app_admin' }] },
        // Matching rules grant APP_C first, then APP_A with multiple roles (highest must win).
        { attribute: 'groups', value: 'eng', org_role: 'org_member', apps: [{ app_id: APP_C, role: 'app_reader' }, { app_id: APP_B, role: 'app_uploader' }] },
        { attribute: 'groups', value: 'lead', apps: [{ app_id: APP_A, role: 'app_developer' }, { app_id: APP_A, role: 'app_reader' }, { app_id: APP_C, role: 'app_admin' }] },
      ],
      default_role: null,
    })

    const access = resolveSsoAccess(orderedMapping, { groups: ['eng', 'lead'] })
    expect(access.managedAppIds).toEqual([APP_A, APP_C, APP_B])
    expect(Object.keys(access.appRoles)).toEqual([APP_A, APP_C, APP_B])
    expect(access.appRoles).toEqual({
      [APP_A]: 'app_developer',
      [APP_C]: 'app_admin',
      [APP_B]: 'app_uploader',
    })
  })

  it('matches reference implementation across 120 randomized role-mapping cases', () => {
    // Reference implementation matching the original nested-scan semantics.
    function highestRef<T extends string>(order: readonly T[], roles: T[]): T | null {
      return roles.reduce<T | null>((best, role) => best === null || order.indexOf(role) > order.indexOf(best) ? role : best, null)
    }
    function uniqueRef(ids: (string | null)[]): string[] {
      return [...new Set(ids.filter((id): id is string => id !== null))]
    }
    function referenceResolveSsoAccess(m: SsoRoleMapping, valuesByAttribute: Record<string, string[]>): SsoAccess {
      const matching = m.rules.filter(rule => valuesByAttribute[rule.attribute]?.includes(rule.value))
      const orgRole = highestRef(SSO_MAPPABLE_ORG_ROLES, matching.flatMap(rule => rule.org_role ?? [])) ?? m.default_role
      const managedAppIds = uniqueRef(m.rules.flatMap(rule => rule.apps.map(app => app.app_id)))
      const managedGroupIds = uniqueRef(m.rules.map(rule => rule.group_id))
      if (orgRole === null)
        return { orgRole, appRoles: {}, groupIds: [], managedAppIds, managedGroupIds }

      const appRoles: Record<string, SsoAppRole> = {}
      for (const appId of managedAppIds) {
        const role = highestRef(SSO_MAPPABLE_APP_ROLES, matching.flatMap(rule => rule.apps.filter(app => app.app_id === appId).map(app => app.role)))
        if (role)
          appRoles[appId] = role
      }
      return { orgRole, appRoles, groupIds: uniqueRef(matching.map(rule => rule.group_id)), managedAppIds, managedGroupIds }
    }

    // Deterministic PRNG so the 120-case matrix is reproducible in CI.
    let seed = 0x5EED10A1
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const randInt = (max: number) => Math.floor(nextRand() * max)
    const pick = <T,>(items: readonly T[]): T => items[randInt(items.length)]!

    const attrs = ['groups', 'role', 'department', 'title'] as const
    const vals = ['v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'] as const
    const appPool = Array.from({ length: 30 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`)
    const groupPool = Array.from({ length: 12 }, (_, i) => `11111111-1111-4111-8111-${String(i + 1).padStart(12, '0')}`)

    for (let tc = 0; tc < 120; tc++) {
      const ruleCount = tc === 0 ? 0 : (tc % 25) + 1
      const rules: SsoRoleMapping['rules'] = []
      for (let r = 0; r < ruleCount; r++) {
        const orgRole: SsoOrgRole | null = nextRand() < 0.45 ? pick(SSO_MAPPABLE_ORG_ROLES) : null
        const groupId: string | null = nextRand() < 0.4 ? pick(groupPool) : null
        const appCount = randInt(8)
        const apps = Array.from({ length: appCount }, () => ({
          app_id: pick(appPool),
          role: pick(SSO_MAPPABLE_APP_ROLES),
        }))
        // Ensure every rule grants at least one thing.
        if (orgRole === null && groupId === null && apps.length === 0)
          apps.push({ app_id: pick(appPool), role: pick(SSO_MAPPABLE_APP_ROLES) })
        rules.push({
          attribute: pick(attrs),
          value: pick(vals),
          org_role: orgRole,
          apps,
          group_id: groupId,
        })
      }
      const defaultRole: SsoOrgRole | null = nextRand() < 0.35 ? pick(SSO_MAPPABLE_ORG_ROLES) : null
      const testMapping: SsoRoleMapping = { rules, default_role: defaultRole }

      const valuesByAttribute: Record<string, string[]> = {}
      for (const attr of attrs) {
        if (nextRand() < 0.85) {
          const count = randInt(6)
          valuesByAttribute[attr] = Array.from({ length: count }, () => pick(vals))
        }
      }

      const actual = resolveSsoAccess(testMapping, valuesByAttribute)
      const expected = referenceResolveSsoAccess(testMapping, valuesByAttribute)
      expect(actual).toEqual(expected)
      expect(Object.keys(actual.appRoles)).toEqual(Object.keys(expected.appRoles))
    }
  })

  it('ignores non-own prototype property names on valuesByAttribute', () => {
    const protoMapping = roleMappingSchema.parse({
      rules: [{ attribute: 'toString', value: 'x', org_role: 'org_admin' }],
      default_role: null,
    })
    expect(resolveSsoAccess(protoMapping, {})).toMatchObject({ orgRole: null, appRoles: {}, groupIds: [] })
  })
})

describe('role mapping parsing', () => {
  it('rejects rules granting nothing, missing attributes and unknown roles', () => {
    expect(roleMappingSchema.safeParse({ rules: [{ attribute: 'groups', value: 'x' }], default_role: null }).success).toBe(false)
    expect(roleMappingSchema.safeParse({ rules: [{ value: 'x', org_role: 'org_member' }], default_role: null }).success).toBe(false)
    expect(roleMappingSchema.safeParse({ rules: [], default_role: 'apikey_manager' }).success).toBe(false)
    expect(roleMappingSchema.safeParse({ rules: [{ attribute: 'groups', value: 'x', apps: [{ app_id: APP_A, role: 'org_admin' }] }], default_role: null }).success).toBe(false)
  })

  it('treats invalid stored mappings as absent', () => {
    expect(parseStoredRoleMapping({ nope: true })).toBeNull()
    expect(parseStoredRoleMapping(null)).toBeNull()
  })

  it('reads each mapped attribute from its own claim', () => {
    expect(mappedAttributes(mapping)).toEqual(['groups', 'role'])
    const claims = {
      [ssoAttributeClaimKey('groups')]: ['a', ' b ', 3],
      [ssoAttributeClaimKey('role')]: 'lead',
    }
    expect(readAttributeValues({ custom_claims: claims }, ['groups', 'role', 'missing'])).toEqual({ groups: ['a', 'b'], role: ['lead'], missing: [] })
  })

  it('derives stable, distinct, safe claim keys', () => {
    const groupsKey = ssoAttributeClaimKey('http://schemas.microsoft.com/ws/2008/06/identity/claims/groups')
    expect(groupsKey).toMatch(/^capgo_attr_[0-9a-f]+$/)
    expect(ssoAttributeClaimKey('http://schemas.microsoft.com/ws/2008/06/identity/claims/groups')).toBe(groupsKey)
    expect(ssoAttributeClaimKey('role')).not.toBe(ssoAttributeClaimKey('groups'))
  })
})
