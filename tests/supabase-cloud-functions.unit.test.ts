import { describe, expect, it } from 'vitest'
import {
  buildCapgoCloudSupabaseDeployArgs,
  CAPGO_CLOUD_SUPABASE_FUNCTIONS,
  listCapgoCloudSkippedSupabaseFunctions,
  listLocalSupabaseFunctions,
} from '../scripts/supabase-cloud-functions'

describe('supabase cloud function allowlist', () => {
  it.concurrent('deploys no Supabase Edge Functions on Capgo cloud by default', () => {
    expect(CAPGO_CLOUD_SUPABASE_FUNCTIONS).toEqual([])
    expect(() => buildCapgoCloudSupabaseDeployArgs()).toThrow('CAPGO_CLOUD_SUPABASE_FUNCTIONS must not be empty')
  })

  it.concurrent('keeps triggers as the only local function', () => {
    expect(listLocalSupabaseFunctions()).toEqual(['triggers'])
  })

  it.concurrent('skips all local functions on Capgo cloud Supabase', () => {
    expect(listCapgoCloudSkippedSupabaseFunctions()).toEqual(['triggers'])
  })

  it.concurrent('skips local functions that are not allowlisted', () => {
    expect(listCapgoCloudSkippedSupabaseFunctions(['ok', 'triggers'])).toEqual(['ok', 'triggers'])
  })

  it.concurrent('builds deploy args from an explicit list', () => {
    expect(buildCapgoCloudSupabaseDeployArgs(['triggers', 'ok'])).toEqual(['triggers', 'ok'])
  })

  it.concurrent('rejects an empty Capgo cloud deploy selection', () => {
    expect(() => buildCapgoCloudSupabaseDeployArgs([])).toThrow('CAPGO_CLOUD_SUPABASE_FUNCTIONS must not be empty')
  })
})
