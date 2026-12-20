import type { TestClient } from './sql-data-client'
import { describe, expect, it } from 'vitest'
import { CLOUDFLARE_API_URL, getSupabaseClient } from './test-utils.ts'

describe('supabase Client Tests', () => {
  it('client creation and database query', async () => {
    const client: TestClient = getSupabaseClient()

    // Test a simple query to the database
    const { data: table_data, error: table_error } = await client
      .from('users')
      .select('*')
      .limit(1)

    if (table_error)
      throw new Error(`Invalid Supabase client: ${table_error.message}`)

    expect(table_data).toBeTruthy()
  })
})

describe('[GET] /ok Function Test', () => {
  it('function invocation', async () => {
    const response = await fetch(`${CLOUDFLARE_API_URL}/ok`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
  })
})
