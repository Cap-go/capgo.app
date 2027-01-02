import assert from 'node:assert/strict'
import { test } from 'bun:test'

const { BUILD_NEEDED_ERROR_EXIT_CODE, formatShortBuildNeeded, getBuildNeededExitCode, getConfiguredDefaultChannel, getNativeDiffLabel, isBuildNeeded, selectDefaultChannelName } = await import('../src/build/needed.ts')

test('maps build requirement to short output and exit code', () => {
  assert.equal(formatShortBuildNeeded(true), 'yes')
  assert.equal(formatShortBuildNeeded(false), 'no')
  assert.equal(getBuildNeededExitCode(true), 1)
  assert.equal(getBuildNeededExitCode(false), 0)
  assert.equal(BUILD_NEEDED_ERROR_EXIT_CODE, 2)
})

test('detects build requirement from native compatibility entries', () => {
  assert.equal(isBuildNeeded([
    {
      name: '@capacitor/camera',
      localVersion: '2.0.0',
      remoteVersion: '1.0.0',
    },
  ]), true)

  assert.equal(isBuildNeeded([
    {
      name: '@capacitor/camera',
      localVersion: undefined,
      remoteVersion: '1.0.0',
    },
  ]), false)
})

test('detects native checksum platform changes', () => {
  assert.equal(getNativeDiffLabel({
    name: 'pkg',
    remoteVersion: '1.0.0',
    localVersion: '1.0.0',
    remoteIosChecksum: 'ios-old',
    localIosChecksum: 'ios-new',
    remoteAndroidChecksum: 'android-old',
    localAndroidChecksum: 'android-new',
  }), 'iOS + Android')

  assert.equal(getNativeDiffLabel({
    name: 'pkg',
    remoteVersion: '1.0.0',
    localVersion: '1.0.0',
    remoteIosChecksum: 'same',
    localIosChecksum: 'same',
    remoteAndroidChecksum: 'android-old',
    localAndroidChecksum: 'android-new',
  }), 'Android')

  assert.equal(getNativeDiffLabel({
    name: 'pkg',
    remoteVersion: '1.0.0',
    localVersion: '1.0.0',
    remoteIosChecksum: undefined,
    localIosChecksum: 'ios-new',
  }), 'iOS')
})

test('resolves configured default channel from Capacitor config', () => {
  assert.equal(getConfiguredDefaultChannel({
    plugins: {
      CapacitorUpdater: {
        defaultChannel: ' production ',
      },
    },
  }), 'production')

  assert.equal(getConfiguredDefaultChannel({
    plugins: {
      CapacitorUpdater: {
        defaultChannel: ' ',
      },
    },
  }), undefined)
})

test('selects a unique public default channel and rejects ambiguous defaults', () => {
  assert.equal(selectDefaultChannelName([
    { name: 'production' },
    { name: ' production ' },
  ]), 'production')

  assert.throws(() => selectDefaultChannelName([]), /No default channel/)
  assert.throws(() => selectDefaultChannelName([
    { name: 'production' },
    { name: 'beta' },
  ]), /Multiple default channels/)
})
