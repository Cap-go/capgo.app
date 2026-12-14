import { describe, expect, it } from 'vitest'
import { getCapacitorMajor, isNewCapacitorMajor, resolveCapgoReleaseAs, resolveMinUpdateVersion } from '../scripts/native-release.ts'

describe('native Capgo releases', () => {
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

  it.concurrent('needs a new store build for a new Capacitor major, even without a plugin change', () => {
    const capacitor = (version: string) => JSON.stringify({ dependencies: { '@capacitor/core': version } })

    expect(isNewCapacitorMajor(capacitor('^10.0.0'), () => capacitor('^9.4.0'))).toBe(true)
    expect(isNewCapacitorMajor(capacitor('^9.4.0'), () => capacitor('^9.0.0'))).toBe(false)
    expect(isNewCapacitorMajor(capacitor('^9.4.0'), () => {
      throw new Error('missing tag')
    })).toBe(true)
  })

  it.concurrent('reads the Capacitor major from package.json', () => {
    expect(getCapacitorMajor('{"devDependencies":{"@capacitor/core":"^9.1.1"}}')).toBe('9')
    expect(getCapacitorMajor('{"dependencies":{"@capacitor/core":"10.0.0"}}')).toBe('10')
    expect(() => getCapacitorMajor('{}')).toThrow('@capacitor/core')
  })
})
