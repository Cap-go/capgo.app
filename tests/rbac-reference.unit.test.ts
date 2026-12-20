import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// supabase/reference/rbac.sql is what a self-host install runs; supabase/seed.sql holds the
// same statements for local development and CI (the seed cannot include a file).
const BEGIN = '-- RBAC catalog: begin'
const END = '-- RBAC catalog: end'

function catalog(path: string): string[] {
  const lines = readFileSync(fileURLToPath(new URL(`../supabase/${path}`, import.meta.url)), 'utf8').split('\n').map(line => line.trim())
  const begin = lines.findIndex(line => line.startsWith(BEGIN))
  const end = lines.findIndex(line => line.startsWith(END))
  if (begin === -1 || end <= begin)
    throw new Error(`${path}: the "${BEGIN}" and "${END}" comments are missing or out of order`)
  return lines.slice(begin + 1, end)
}

describe('RBAC catalog', () => {
  it('is the same in supabase/reference/rbac.sql and supabase/seed.sql', () => {
    const reference = catalog('reference/rbac.sql')
    expect(reference.length).toBeGreaterThan(100)
    // A difference means one copy was edited alone: make the same edit in the other file.
    expect(catalog('seed.sql')).toEqual(reference)
  })
})
