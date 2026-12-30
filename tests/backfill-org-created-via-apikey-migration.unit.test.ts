import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

function backfillBlock(path: string) {
  const sql = readFileSync(new URL(path, import.meta.url), 'utf8')
  return /^DO \$backfill\$\n[\s\S]*?^\$backfill\$;$/m.exec(sql)?.[0]
}

describe('org created_via_apikey_rbac_id backfill', () => {
  it('is tested by pgTAP with the exact block the migration runs', () => {
    const migration = backfillBlock('../backend/migrations/20261230080700_backfill_org_created_via_apikey.sql')
    expect(migration).toBeDefined()
    expect(backfillBlock('../backend/tests/135_test_backfill_org_created_via_apikey.sql')).toBe(migration)
  })
})
