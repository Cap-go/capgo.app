import { expect, test } from 'bun:test'
import { format } from '@std/semver'
import { optionsUploadSchema } from '../src/schemas/bundle'
import { safeParseSchema } from '../src/schemas/schema_validation'
import { CliUserError } from '../src/shared/cli-user-error'
import { fixSemver, parseFlexibleSemver } from '../src/shared/semver'
import { regexSemver } from '../src/utils'
import { autoBumpVersion, autoBumpVersionBy, normalizeAutoBumpInput, normalizeAutoBumpLevel } from '../src/versionHelpers'

test('bundle versions must be strict semver', () => {
  for (const version of ['1.5.0', '1.0.0', '1.5.10'])
    expect(regexSemver.test(version)).toBe(true)
  for (const version of ['1.5.00', '1.05.0', '01.5.0'])
    expect(regexSemver.test(version)).toBe(false)
})

test('flexible semver pads short versions and rejects invalid or reserved names', () => {
  expect(fixSemver('1')).toBe('1.0.0')
  expect(fixSemver('3.1')).toBe('3.1.0')
  expect(format(parseFlexibleSemver('1.0', 'bundle'))).toBe('1.0.0')
  expect(() => parseFlexibleSemver('not-a-version', 'bundle')).toThrow(CliUserError)
  for (const reserved of ['unknown', 'builtin', ' unknown '])
    expect(() => parseFlexibleSemver(reserved, 'bundle')).toThrow(/reserved bundle name/)
})

test('auto bump increments the requested level', () => {
  expect(autoBumpVersion('0.0.9')).toBe('0.0.10')
  expect(autoBumpVersionBy('1.9.0', 'minor')).toBe('1.10.0')
  expect(autoBumpVersionBy('1.0.0')).toBe('1.1.0')
  expect(autoBumpVersionBy('2.3.4', 'major')).toBe('3.0.0')
  expect(autoBumpVersionBy('1.2.3', 'metadata')).toBe('1.2.4-0')
  expect(autoBumpVersionBy('1.2.3-beta.0', 'metadata')).toBe('1.2.3-beta.1')
  expect(normalizeAutoBumpLevel(true)).toBe('minor')
  expect(normalizeAutoBumpLevel('Fix')).toBe('patch')
  expect(normalizeAutoBumpLevel('nope')).toBeUndefined()
  expect(normalizeAutoBumpInput('Ai')).toBe('ai')
})

test('upload options validate rollout and concurrency bounds', () => {
  const valid = (options: object) => safeParseSchema(optionsUploadSchema, { apikey: 'test-key', ...options }).success
  expect(valid({ rollout: 12.5, rolloutPercentageBps: 1250, rolloutAdvance: true, rolloutCacheTtlSeconds: 3600, deltaUploadConcurrency: 500 })).toBe(true)
  for (const options of [{ rollout: -1 }, { rollout: 100.1 }, { rolloutPercentageBps: 10001 }, { rolloutCacheTtlSeconds: 59 }, { deltaUploadConcurrency: 0 }, { deltaUploadConcurrency: 501 }])
    expect(valid(options)).toBe(false)
})
