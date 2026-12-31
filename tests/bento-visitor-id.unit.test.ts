import { describe, expect, it } from 'vitest'
import {
  bentoVisitorIdLookupCandidates,
  bentoVisitorIdRateLimitKey,
  isBentoVisitorId,
  normalizeBentoVisitorId,
} from '../backend/functions/_backend/utils/bento_visitor_id.ts'

const VISITOR_UUID_DASHED = '11111111-1111-4111-8111-111111111111'
const VISITOR_UUID_HEX = '11111111111141118111111111111111'

describe('bento visitor id', () => {
  it('accepts dashed and 32-hex visitor ids', () => {
    expect(isBentoVisitorId(VISITOR_UUID_DASHED)).toBe(true)
    expect(isBentoVisitorId(VISITOR_UUID_HEX)).toBe(true)
    expect(isBentoVisitorId('user@example.com')).toBe(false)
  })

  it('normalizes casing and whitespace while preserving caller format', () => {
    expect(normalizeBentoVisitorId(`  ${VISITOR_UUID_DASHED.toUpperCase()}  `)).toBe(VISITOR_UUID_DASHED)
    expect(normalizeBentoVisitorId(`  ${VISITOR_UUID_HEX.toUpperCase()}  `)).toBe(VISITOR_UUID_HEX)
    expect(normalizeBentoVisitorId('not-an-id')).toBeNull()
  })

  it('shares one compact rate-limit key for dashed and 32-hex ids', () => {
    expect(bentoVisitorIdRateLimitKey(VISITOR_UUID_DASHED)).toBe(VISITOR_UUID_HEX)
    expect(bentoVisitorIdRateLimitKey(VISITOR_UUID_DASHED.toUpperCase())).toBe(VISITOR_UUID_HEX)
    expect(bentoVisitorIdRateLimitKey(VISITOR_UUID_HEX)).toBe(VISITOR_UUID_HEX)
  })

  it('returns lookup candidates with caller format first and alternate format as fallback', () => {
    expect(bentoVisitorIdLookupCandidates(VISITOR_UUID_DASHED)).toEqual([VISITOR_UUID_DASHED, VISITOR_UUID_HEX])
    expect(bentoVisitorIdLookupCandidates(VISITOR_UUID_HEX)).toEqual([VISITOR_UUID_HEX, VISITOR_UUID_DASHED])
    expect(bentoVisitorIdLookupCandidates('not-an-id')).toEqual([])
  })
})
