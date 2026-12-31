import type { CliApiKeyMetadata, CliKeyBinding, CliLoginKeyDependencies, CliLoginOrganization, CliOwnedKey } from '../src/services/cliLogin'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { filterApiKeyListRows } from '../src/services/apikeys'
import { highlightParts } from '../src/services/changelog'
import { prepareCliLoginKey } from '../src/services/cliLogin'

const stripeMocks = vi.hoisted(() => ({
  locale: 'en-GB',
}))

vi.mock('~/modules/i18n', () => ({
  i18n: { global: { t: (key: string) => key, locale: { value: 'en' } } },
}))

vi.mock('~/services/attributionCookies', () => ({
  getAffonsoReferral: vi.fn(),
  getDatafastAttribution: vi.fn(),
}))

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: vi.fn(),
}))

vi.mock('~/services/formatLocale', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/formatLocale')>()
  return {
    ...actual,
    getFormatLocale: () => stripeMocks.locale,
  }
})

function referenceHighlightParts(text: string, query: string) {
  const words = query.split(/\s+/).filter(Boolean).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
  if (!words.length)
    return [{ text, match: false }]
  const pattern = new RegExp(`(${words.join('|')})`, 'gi')
  return text.split(pattern).filter(Boolean).map(part => ({
    text: part,
    match: words.some(word => new RegExp(`^${word}$`, 'i').test(part)),
  }))
}

describe('highlightParts parity and bounded regex cache', () => {
  it.concurrent('matches the reference implementation across edge cases', () => {
    const cases: Array<[string, string]> = [
      ['', ''],
      ['', '   \t\n  '],
      ['Fix Android crash', ''],
      ['Fix Android crash', '   \t\n  '],
      ['', 'android'],
      ['Fix Android crash', 'android'],
      ['Fix Android crash', '  ANDROID  '],
      ['Fix ANDROID and android crashes', 'android crash'],
      ['androidandroid', 'android'],
      ['TestTest', 'test'],
      ['No match here', 'capacitor'],
      ['exact', 'EXACT'],
      ['a+b*c?d^e$f{g}h(i)j|k[l]m\\n.o', '+ * ? ^ $ { } ( ) | [ ] \\ .'],
      ['Price is $100.00 (USD) [v1+2] \\ok', '$100.00 (USD) [v1+2] \\ok'],
      ['apple app application', 'app apple'],
      ['apple app application', 'apple app'],
      ['Fix   multiple   spaces', '  fix    spaces  '],
      ['Repeated word word word', 'word word'],
      ['İstanbul and istanbul', 'İ'],
    ]

    for (const [text, query] of cases) {
      expect(highlightParts(text, query), `text=${JSON.stringify(text)} query=${JSON.stringify(query)}`)
        .toEqual(referenceHighlightParts(text, query))
    }
  })

  it.concurrent('produces stable output across repeated calls and cache eviction past 64 entries', () => {
    const text = 'Fixed Android crash in Capacitor plugin v8.0.0 (+delta)'
    for (let i = 0; i < 80; i++) {
      const query = `android token-${i} +delta`
      expect(highlightParts(text, query)).toEqual(referenceHighlightParts(text, query))
    }

    // Re-query an evicted early entry and a hot entry multiple times to verify no stateful regex issues.
    for (let repeat = 0; repeat < 3; repeat++) {
      expect(highlightParts(text, 'android token-0 +delta'))
        .toEqual(referenceHighlightParts(text, 'android token-0 +delta'))
      expect(highlightParts(text, 'android token-79 +delta'))
        .toEqual(referenceHighlightParts(text, 'android token-79 +delta'))
    }
  })
})

interface FilterTestRow {
  id: number
  orgIds: string[]
  appIds: string[]
  searchable: Array<string | null | undefined>
}

function referenceFilterApiKeyListRows<T>(
  rows: T[],
  options: Parameters<typeof filterApiKeyListRows<T>>[1],
) {
  const query = options.searchQuery.toLowerCase()
  const searchableRows = query
    ? rows.filter(row => options.getSearchableValues(row)
        .some(value => value?.toLowerCase().includes(query) ?? false))
    : [...rows]

  let scopedRows = searchableRows
  if (options.orgFilterIds.length > 0) {
    scopedRows = scopedRows.filter(row => options.orgFilterIds
      .some(orgId => options.getOrgIds(row).includes(orgId)))
  }
  if (options.appFilterIds.length > 0) {
    scopedRows = scopedRows.filter(row => options.appFilterIds
      .some(appId => options.getAppIds(row).includes(appId)))
  }

  const hasScopeFilter = options.orgFilterIds.length > 0 || options.appFilterIds.length > 0
  return {
    rows: scopedRows,
    hiddenByScopeCount: hasScopeFilter ? searchableRows.length - scopedRows.length : 0,
  }
}

describe('filterApiKeyListRows parity and O(1) scope membership', () => {
  const sampleRows: FilterTestRow[] = [
    { id: 1, orgIds: ['org-1'], appIds: ['app-1', 'app-2'], searchable: ['Deploy key', null] },
    { id: 2, orgIds: ['org-2', 'org-3'], appIds: ['app-2'], searchable: [undefined, 'CI key'] },
    { id: 3, orgIds: [], appIds: [], searchable: ['Global key'] },
    { id: 4, orgIds: ['org-1', 'org-3'], appIds: ['app-3'], searchable: ['Deploy staging'] },
    { id: 5, orgIds: ['org-4'], appIds: ['app-1'], searchable: ['Readonly'] },
  ]

  it.concurrent('matches reference output across filter combinations and returns a shallow copy', () => {
    const scenarios = [
      { searchQuery: '', orgFilterIds: [], appFilterIds: [] },
      { searchQuery: 'DEPLOY', orgFilterIds: [], appFilterIds: [] },
      { searchQuery: '', orgFilterIds: ['org-1', 'org-1', 'org-3'], appFilterIds: [] },
      { searchQuery: '', orgFilterIds: [], appFilterIds: ['app-1', 'app-2'] },
      { searchQuery: 'deploy', orgFilterIds: ['org-1'], appFilterIds: ['app-2', 'app-3'] },
      { searchQuery: 'missing', orgFilterIds: ['org-1'], appFilterIds: ['app-1'] },
      { searchQuery: '', orgFilterIds: ['org-999'], appFilterIds: ['app-1'] },
    ]

    for (const scenario of scenarios) {
      const options = {
        ...scenario,
        getOrgIds: (row: FilterTestRow) => row.orgIds,
        getAppIds: (row: FilterTestRow) => row.appIds,
        getSearchableValues: (row: FilterTestRow) => row.searchable,
      }
      expect(filterApiKeyListRows(sampleRows, options))
        .toEqual(referenceFilterApiKeyListRows(sampleRows, options))
    }

    const unfiltered = filterApiKeyListRows(sampleRows, {
      searchQuery: '',
      orgFilterIds: [],
      appFilterIds: [],
      getOrgIds: row => row.orgIds,
      getAppIds: row => row.appIds,
      getSearchableValues: row => row.searchable,
    })
    expect(unfiltered.rows).not.toBe(sampleRows)
    expect(filterApiKeyListRows([], {
      searchQuery: '',
      orgFilterIds: ['org-1'],
      appFilterIds: ['app-1'],
      getOrgIds: () => [],
      getAppIds: () => [],
      getSearchableValues: () => [],
    })).toEqual({ rows: [], hiddenByScopeCount: 0 })
  })

  it.concurrent('calls getOrgIds and getAppIds at most once per row and skips inactive filters', () => {
    const getOrgIds = vi.fn((row: FilterTestRow) => row.orgIds)
    const getAppIds = vi.fn((row: FilterTestRow) => row.appIds)

    filterApiKeyListRows(sampleRows, {
      searchQuery: '',
      orgFilterIds: [],
      appFilterIds: [],
      getOrgIds,
      getAppIds,
      getSearchableValues: row => row.searchable,
    })
    expect(getOrgIds).not.toHaveBeenCalled()
    expect(getAppIds).not.toHaveBeenCalled()

    const orgFilterIds = ['org-1', 'org-2', 'org-3', 'org-x', 'org-y']
    const appFilterIds = ['app-1', 'app-2', 'app-3', 'app-x', 'app-y']
    const result = filterApiKeyListRows(sampleRows, {
      searchQuery: '',
      orgFilterIds,
      appFilterIds,
      getOrgIds,
      getAppIds,
      getSearchableValues: row => row.searchable,
    })

    // 5 rows total -> getOrgIds called once per row (not 5 * 5 = 25).
    expect(getOrgIds).toHaveBeenCalledTimes(sampleRows.length)
    // Only rows 1, 2, 4 matched orgFilterIds -> getAppIds called once for each of those 3 rows.
    expect(getAppIds).toHaveBeenCalledTimes(3)
    expect(result.rows.map(r => r.id)).toEqual([1, 2, 4])
    expect(result.hiddenByScopeCount).toBe(2)
  })
})

describe('formatStripeAmount parity and bounded Intl.NumberFormat cache', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    stripeMocks.locale = 'en-GB'
  })

  it('matches Intl.NumberFormat output, reuses cached formatters, reacts to locale changes, and preserves fallback', async () => {
    vi.resetModules()
    const RealNumberFormat = Intl.NumberFormat
    const constructorSpy = vi.fn((locale?: string, options?: Intl.NumberFormatOptions) => new RealNumberFormat(locale, options))
    vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (this: unknown, locale?: string | string[], options?: Intl.NumberFormatOptions) {
      return constructorSpy(typeof locale === 'string' ? locale : locale?.[0], options)
    } as unknown as typeof Intl.NumberFormat)

    const { formatStripeAmount } = await import('../src/services/stripe')

    stripeMocks.locale = 'en-GB'
    expect(formatStripeAmount(1400, 'usd')).toBe(new RealNumberFormat('en-GB', { style: 'currency', currency: 'USD' }).format(14))
    expect(formatStripeAmount(2550, 'USD')).toBe(new RealNumberFormat('en-GB', { style: 'currency', currency: 'USD' }).format(25.5))
    expect(formatStripeAmount(-500, 'usd')).toBe(new RealNumberFormat('en-GB', { style: 'currency', currency: 'USD' }).format(-5))
    expect(formatStripeAmount(0, 'usd')).toBe(new RealNumberFormat('en-GB', { style: 'currency', currency: 'USD' }).format(0))
    // All four USD calls share one cached formatter.
    expect(constructorSpy).toHaveBeenCalledTimes(1)

    // Zero-decimal and three-decimal Stripe currencies.
    expect(formatStripeAmount(1500, 'jpy')).toBe(new RealNumberFormat('en-GB', { style: 'currency', currency: 'JPY' }).format(1500))
    expect(formatStripeAmount(1500, 'kwd')).toBe(new RealNumberFormat('en-GB', { style: 'currency', currency: 'KWD' }).format(1.5))
    expect(constructorSpy).toHaveBeenCalledTimes(3)

    // Switching locale creates a distinct entry; switching back hits the existing cache entry.
    stripeMocks.locale = 'fr-FR'
    expect(formatStripeAmount(1400, 'usd')).toBe(new RealNumberFormat('fr-FR', { style: 'currency', currency: 'USD' }).format(14))
    expect(constructorSpy).toHaveBeenCalledTimes(4)

    stripeMocks.locale = 'en-GB'
    expect(formatStripeAmount(1400, 'usd')).toBe(new RealNumberFormat('en-GB', { style: 'currency', currency: 'USD' }).format(14))
    expect(constructorSpy).toHaveBeenCalledTimes(4)

    // Invalid currency falls back identically to `${value} ${currency.toUpperCase()}` without breaking cache.
    expect(formatStripeAmount(1450, 'invalid')).toBe('14.5 INVALID')
    expect(formatStripeAmount(1450, '')).toBe('14.5 ')
    expect(formatStripeAmount(1400, 'usd')).toBe(new RealNumberFormat('en-GB', { style: 'currency', currency: 'USD' }).format(14))
  })

  it('evicts oldest cached formatter once the 64-entry cap is exceeded', async () => {
    vi.resetModules()
    const RealNumberFormat = Intl.NumberFormat
    const constructorSpy = vi.fn((locale?: string, options?: Intl.NumberFormatOptions) => new RealNumberFormat(locale, options))
    vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (this: unknown, locale?: string | string[], options?: Intl.NumberFormatOptions) {
      return constructorSpy(typeof locale === 'string' ? locale : locale?.[0], options)
    } as unknown as typeof Intl.NumberFormat)

    const { formatStripeAmount } = await import('../src/services/stripe')

    const locales = ['en-GB', 'en-US', 'fr-FR', 'de-DE', 'es-ES', 'it-IT', 'ja-JP', 'ko-KR', 'pt-BR']
    const currencies = ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF', 'SEK']
    // 9 * 8 = 72 unique valid (locale, currency) pairs (> 64 limit).
    for (const locale of locales) {
      stripeMocks.locale = locale
      for (const currency of currencies)
        formatStripeAmount(1000, currency)
    }
    expect(constructorSpy).toHaveBeenCalledTimes(72)

    // Most recent entry is still cached.
    stripeMocks.locale = 'pt-BR'
    formatStripeAmount(2000, 'SEK')
    expect(constructorSpy).toHaveBeenCalledTimes(72)

    // First entry ('en-GB|USD') was evicted so calling it constructs a new formatter.
    stripeMocks.locale = 'en-GB'
    formatStripeAmount(2000, 'USD')
    expect(constructorSpy).toHaveBeenCalledTimes(73)
  })
})

function makeOrg(overrides: Partial<CliLoginOrganization> = {}): CliLoginOrganization {
  return {
    'gid': 'org-target',
    'name': 'Target',
    'role': 'org_admin',
    'is_invite': false,
    'enforcing_2fa': false,
    '2fa_has_access': true,
    'password_policy_config': null,
    'password_has_access': true,
    'enforce_hashed_api_keys': false,
    'require_apikey_expiration': false,
    'max_apikey_expiration_days': null,
    ...overrides,
  }
}

function makeDeps(overrides: Partial<CliLoginKeyDependencies> = {}): CliLoginKeyDependencies {
  return {
    hasRequiredPermissions: vi.fn(async () => true),
    listMetadata: vi.fn(async () => []),
    listOwnedKeys: vi.fn(async () => []),
    listBindings: vi.fn(async () => []),
    createKey: vi.fn(async () => ({ key: 'created-secret' })),
    ...overrides,
  }
}

describe('prepareCliLoginKey pre-grouped live bindings parity', () => {
  const now = new Date('2026-08-15T12:00:00.000Z')

  it.concurrent('enforces exact strict expiry boundary (<= excluded, > included) and excludes invalid dates', async () => {
    const keyMeta: CliApiKeyMetadata = {
      id: 1,
      name: 'Capgo CLI',
      rbac_id: 'rbac-1',
      created_at: '2026-08-01T00:00:00Z',
      expires_at: null,
      is_hashed_key: false,
      global_permissions: [],
    }
    const owned: CliOwnedKey = {
      id: 1,
      name: 'Capgo CLI',
      key: 'existing-secret',
      rbac_id: 'rbac-1',
      created_at: '2026-08-01T00:00:00Z',
      expires_at: null,
    }

    // expires_at === now -> excluded (strict >)
    await expect(prepareCliLoginKey([makeOrg()], makeDeps({
      listMetadata: async () => [keyMeta],
      listOwnedKeys: async () => [owned],
      listBindings: async () => [{
        principal_id: 'rbac-1',
        role_name: 'org_admin',
        scope_type: 'org',
        org_id: 'org-target',
        expires_at: '2026-08-15T12:00:00.000Z',
      }],
    }), now)).resolves.toMatchObject({ status: 'ready', reused: false, secret: 'created-secret' })

    // expires_at = now + 1ms -> included
    await expect(prepareCliLoginKey([makeOrg()], makeDeps({
      listMetadata: async () => [keyMeta],
      listOwnedKeys: async () => [owned],
      listBindings: async () => [{
        principal_id: 'rbac-1',
        role_name: 'org_admin',
        scope_type: 'org',
        org_id: 'org-target',
        expires_at: '2026-08-15T12:00:00.001Z',
      }],
    }), now)).resolves.toMatchObject({ status: 'ready', reused: true, secret: 'existing-secret' })

    // Invalid expires_at string (NaN) -> excluded (does NOT fall through as valid)
    await expect(prepareCliLoginKey([makeOrg()], makeDeps({
      listMetadata: async () => [keyMeta],
      listOwnedKeys: async () => [owned],
      listBindings: async () => [{
        principal_id: 'rbac-1',
        role_name: 'org_admin',
        scope_type: 'org',
        org_id: 'org-target',
        expires_at: 'not-a-valid-date',
      }],
    }), now)).resolves.toMatchObject({ status: 'ready', reused: false, secret: 'created-secret' })

    // Null / empty expires_at -> included, while an expired extra binding on the same key is ignored
    await expect(prepareCliLoginKey([makeOrg()], makeDeps({
      listMetadata: async () => [keyMeta],
      listOwnedKeys: async () => [owned],
      listBindings: async () => [
        {
          principal_id: 'rbac-1',
          role_name: 'org_admin',
          scope_type: 'org',
          org_id: 'org-target',
          expires_at: null,
        },
        {
          principal_id: 'rbac-1',
          role_name: 'org_admin',
          scope_type: 'org',
          org_id: 'org-expired',
          expires_at: '2026-08-15T12:00:00.000Z',
        },
        {
          principal_id: 'rbac-1',
          role_name: 'org_admin',
          scope_type: 'org',
          org_id: 'org-invalid-date',
          expires_at: 'invalid-date',
        },
      ],
    }), now)).resolves.toMatchObject({ status: 'ready', reused: true, secret: 'existing-secret' })
  })

  it.concurrent('preserves candidate ordering (lowest managed number, then newest created_at) across many keys', async () => {
    const ownedKeys: CliOwnedKey[] = [
      { id: 10, name: 'Capgo CLI (2)', key: 'secret-num-2', rbac_id: 'rbac-10', created_at: '2026-08-10T00:00:00Z', expires_at: null },
      { id: 11, name: 'Capgo CLI', key: 'secret-older', rbac_id: 'rbac-11', created_at: '2026-08-01T00:00:00Z', expires_at: null },
      { id: 12, name: 'Capgo CLI', key: 'secret-newer', rbac_id: 'rbac-12', created_at: '2026-08-05T00:00:00Z', expires_at: null },
    ]
    const metadata: CliApiKeyMetadata[] = ownedKeys.map(key => ({
      id: key.id,
      name: key.name,
      rbac_id: key.rbac_id,
      created_at: key.created_at,
      expires_at: null,
      is_hashed_key: false,
      global_permissions: [],
    }))
    const bindings: CliKeyBinding[] = ownedKeys.map(key => ({
      principal_id: key.rbac_id,
      role_name: 'org_admin',
      scope_type: 'org',
      org_id: 'org-target',
      expires_at: '2026-09-01T00:00:00Z',
    }))

    await expect(prepareCliLoginKey([makeOrg()], makeDeps({
      listMetadata: async () => metadata,
      listOwnedKeys: async () => ownedKeys,
      listBindings: async () => bindings,
    }), now)).resolves.toMatchObject({
      status: 'ready',
      reused: true,
      keyName: 'Capgo CLI',
      secret: 'secret-newer',
    })
  })

  it.concurrent('reuses the exact matching candidate among many keys and ignores unrelated or undefined principal_ids', async () => {
    const ownedKeys: CliOwnedKey[] = Array.from({ length: 60 }, (_, idx) => ({
      id: idx + 1,
      name: idx === 0 ? 'Capgo CLI' : `Capgo CLI (${idx + 1})`,
      key: `secret-${idx + 1}`,
      rbac_id: idx === 59 ? 'rbac-match' : `rbac-${idx + 1}`,
      created_at: '2026-08-01T00:00:00Z',
      expires_at: null,
    }))
    const metadata: CliApiKeyMetadata[] = ownedKeys.map(key => ({
      id: key.id,
      name: key.name,
      rbac_id: key.rbac_id,
      created_at: key.created_at,
      expires_at: null,
      is_hashed_key: false,
      global_permissions: [],
    }))
    const allBindings: CliKeyBinding[] = [
      { role_name: 'org_admin', scope_type: 'org', org_id: 'org-target' }, // undefined principal_id
      ...ownedKeys.map((key, idx) => ({
        principal_id: key.rbac_id,
        role_name: 'org_admin',
        scope_type: 'org',
        org_id: idx === 59 ? 'org-target' : `org-other-${idx}`,
        expires_at: '2026-09-01T00:00:00Z',
      })),
    ]

    await expect(prepareCliLoginKey([makeOrg()], makeDeps({
      listMetadata: async () => metadata,
      listOwnedKeys: async () => ownedKeys,
      listBindings: async () => allBindings,
    }), now)).resolves.toMatchObject({
      status: 'ready',
      reused: true,
      keyName: 'Capgo CLI (60)',
      secret: 'secret-60',
    })
  })
})
