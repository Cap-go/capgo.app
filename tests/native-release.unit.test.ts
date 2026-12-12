import type { Compatibility } from '../cli/src/schemas/common'
import { describe, expect, it } from 'vitest'
import { getCapacitorMajor, getNativeChanges, resolveCapgoReleaseAs, resolveMinUpdateVersion } from '../scripts/native-release.ts'

const notifications = '@capgo/capacitor-notifications'

function entry(overrides: Partial<Compatibility> = {}): Compatibility {
  return {
    name: notifications,
    localVersion: '9.2.0',
    remoteVersion: '9.1.1',
    localIosChecksum: 'ios',
    remoteIosChecksum: 'ios',
    localAndroidChecksum: 'android',
    remoteAndroidChecksum: 'android',
    ...overrides,
  }
}

describe('native Capgo releases', () => {
  it.concurrent('ignores a notifications plugin release without native changes', () => {
    expect(getNativeChanges([entry()], () => false)).toEqual([])
  })

  it.concurrent('keeps a notifications plugin release with native changes', () => {
    expect(getNativeChanges([entry()], () => true)).toEqual([notifications])
    expect(getNativeChanges([entry({ localIosChecksum: 'other' })], () => false)).toEqual([notifications])
    expect(getNativeChanges([entry({ remoteVersion: undefined })], () => false)).toEqual([notifications])
  })

  it.concurrent('always trusts the version of plugins released outside this repository', () => {
    const updater = entry({ name: '@capgo/capacitor-updater' })

    expect(getNativeChanges([updater, entry()], () => false)).toEqual(['@capgo/capacitor-updater'])
  })

  it.concurrent('cuts a major only for a new Capacitor major or a requested one', () => {
    expect(resolveCapgoReleaseAs('patch', false, false)).toBe('patch')
    expect(resolveCapgoReleaseAs('minor', false, false)).toBe('minor')
    expect(resolveCapgoReleaseAs('patch', true, false)).toBe('minor')
    expect(resolveCapgoReleaseAs('minor', true, false)).toBe('minor')
    expect(resolveCapgoReleaseAs('patch', true, true)).toBe('major')
    expect(resolveCapgoReleaseAs('major', false, false)).toBe('major')
  })

  it.concurrent('raises the minimum store version only with a native change', () => {
    expect(resolveMinUpdateVersion('29.1.0', true, '28.0.0')).toBe('29.1.0')
    expect(resolveMinUpdateVersion('29.1.1', false, '29.1.0')).toBe('29.1.0')
    expect(resolveMinUpdateVersion('29.0.1', false, null)).toBe('28.0.0')
  })

  it.concurrent('reads the Capacitor major from package.json', () => {
    expect(getCapacitorMajor('{"devDependencies":{"@capacitor/core":"^9.1.1"}}')).toBe('9')
    expect(getCapacitorMajor('{"dependencies":{"@capacitor/core":"10.0.0"}}')).toBe('10')
    expect(() => getCapacitorMajor('{}')).toThrow('@capacitor/core')
  })
})
