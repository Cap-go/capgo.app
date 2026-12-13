import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import { buildPlanValidationExpression } from '../supabase/functions/_backend/utils/pg.ts'
import * as schema from '../supabase/functions/_backend/utils/postgres_schema.ts'

const pgDialect = new PgDialect()

describe('plan validation SQL', () => {
  it.concurrent('keeps plan checks limited to succeeded subscriptions', () => {
    const expression = buildPlanValidationExpression(['mau'], schema.apps.owner_org)
    const { sql: sqlText } = pgDialect.sqlToQuery(expression)

    expect(sqlText).toContain('= \'succeeded\'')
    expect(sqlText).not.toContain('past_due')
    expect(sqlText).toContain('mau_exceeded = false')
  })
})
