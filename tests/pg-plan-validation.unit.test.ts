import { compileSql, sql } from '../supabase/functions/_backend/plugin_runtime/utils/pg_sql.ts'
import { describe, expect, it } from 'vitest'

import { buildPlanValidationExpression } from '../supabase/functions/_backend/utils/pg.ts'


describe('plan validation SQL', () => {
  it.concurrent('keeps plan checks limited to succeeded subscriptions', () => {
    const expression = buildPlanValidationExpression(['mau'], sql`apps.owner_org`)
    const { sql: sqlText } = compileSql(expression)

    expect(sqlText).toContain('= \'succeeded\'')
    expect(sqlText).not.toContain('past_due')
    expect(sqlText).toContain('mau_exceeded = false')
  })
})
