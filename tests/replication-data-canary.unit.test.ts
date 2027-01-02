import { afterEach, describe, expect, it } from 'vitest'
import {
  clearDataCanaryCacheForTests,
  evaluateAppVersionsCanary,
} from '../backend/functions/_backend/public/replication.ts'

describe('replication data canary evaluation', () => {
  afterEach(() => {
    clearDataCanaryCacheForTests()
  })

  it('accepts similar app_versions counts within 1%', () => {
    expect(evaluateAppVersionsCanary(1000, 995)).toMatchObject({
      status: 'ok',
      diff: 5,
      reasons: [],
    })
  })

  it.each([
    ['empty replica when primary has rows', 120, 0, 'replica_empty'],
    ['empty replica even when primary is empty', 0, 0, 'replica_empty'],
    ['count drift above threshold', 1000, 900, 'count_mismatch'],
  ])('rejects %s', (_name, primary, replica, reason) => {
    expect(evaluateAppVersionsCanary(primary, replica)).toMatchObject({
      status: 'ko',
      reasons: [reason],
    })
  })
})
