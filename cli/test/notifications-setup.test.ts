import { describe, expect, test } from 'bun:test'
import { getNotificationPackageSpecs } from '../src/notifications/setup'

describe('getNotificationPackageSpecs', () => {
  test.each([
    ['7.6.11', 7],
    ['^7.0.0', 7],
    ['8.6.2', 8],
    ['^8.4.2', 8],
    ['~8.4', 8],
    ['8.x', 8],
    ['8', 8],
    ['9.1.1', 9],
    ['9.0.0-beta.1', 9],
    ['10.0.0', 10],
  ])('pins both packages to the Capacitor major for %s', (version, major) => {
    expect(getNotificationPackageSpecs(version)).toEqual([
      `@capgo/capacitor-notifications@${major}`,
      `@capgo/capacitor-updater@${major}`,
    ])
  })

  test.each([null, '', 'latest', 'catalog:', 'workspace:*', '*', '>8', '>=8.4.2', '<9', '>=8.4.2 <10', '8 - 9', '^8.0.0 || ^9.0.0', '^8.0.0||^9.0.0'])('fails instead of installing an unpinned version for %p', (version) => {
    expect(() => getNotificationPackageSpecs(version)).toThrow('Cannot detect the @capacitor/core version')
  })

  test('rejects Capacitor majors without a compatible plugin', () => {
    expect(() => getNotificationPackageSpecs('6.2.1')).toThrow('requires Capacitor 7 or newer')
  })
})
