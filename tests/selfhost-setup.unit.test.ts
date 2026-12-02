import { describe, expect, it } from 'vitest'
import { psqlFailure } from '../scripts/local-db'
import { readSetupUrls } from '../scripts/selfhost-setup'

const DATABASE_URL = 'postgresql://postgres:secret@db:5432/postgres'
const SUPABASE_ADMIN_URL = 'postgres://supabase_admin:secret@db:5432/postgres'

describe('readSetupUrls', () => {
  it('maps each role to its URL', () => {
    expect(readSetupUrls({ DATABASE_URL, SUPABASE_ADMIN_URL })).toEqual({
      postgres: DATABASE_URL,
      supabase_admin: SUPABASE_ADMIN_URL,
    })
  })

  it('names the missing variable', () => {
    expect(() => readSetupUrls({ DATABASE_URL })).toThrow('SUPABASE_ADMIN_URL is not set')
    expect(() => readSetupUrls({ DATABASE_URL: '  ', SUPABASE_ADMIN_URL })).toThrow('DATABASE_URL is not set')
  })

  it('rejects values that are not postgres URLs without echoing them', () => {
    expect(() => readSetupUrls({ DATABASE_URL: 'host=db password=hunter2', SUPABASE_ADMIN_URL })).toThrow('DATABASE_URL is not a valid URL')
    expect(() => readSetupUrls({ DATABASE_URL: 'host=db password=hunter2', SUPABASE_ADMIN_URL })).not.toThrow(/hunter2/)
    expect(() => readSetupUrls({ DATABASE_URL: 'mysql://root:pw@db/capgo', SUPABASE_ADMIN_URL })).toThrow('DATABASE_URL must start with postgresql://')
  })
})

describe('psqlFailure', () => {
  it('names the migration being applied and keeps only the error lines', () => {
    const stdout = 'Applying 1_a.sql\nApplying 2_b.sql\n'
    const stderr = 'psql:<stdin>:12: ERROR:  relation "x" does not exist\nnoise\nLINE 1: SELECT * FROM x\n'
    expect(psqlFailure('migrations', stdout, stderr)).toBe(
      'Applying 2_b.sql failed:\npsql:<stdin>:12: ERROR:  relation "x" does not exist\nLINE 1: SELECT * FROM x',
    )
  })

  it('falls back to the label and raw stderr', () => {
    expect(psqlFailure('bootstrap.sql', '', 'could not connect')).toBe('bootstrap.sql failed:\ncould not connect')
  })
})
