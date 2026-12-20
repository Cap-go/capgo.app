#!/usr/bin/env node
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { channelSelfInstallSpec, listPackageJsonPaths, packageJsonInstallDir, planChannelSelfUpgrade } from '../src/channel/self-upgrade.ts'

const current = planChannelSelfUpgrade('5.34.0')
assert.equal(current.kind, 'current')

const newer = planChannelSelfUpgrade('5.40.1')
assert.equal(newer.kind, 'current')

const legacy = planChannelSelfUpgrade('5.9.5')
assert.equal(legacy.kind, 'upgrade')
assert.equal(legacy.range, '^5.34.0')
assert.equal(channelSelfInstallSpec(legacy.range), '@capgo/capacitor-updater@^5.34.0')

const six = planChannelSelfUpgrade('6.10.0')
assert.equal(six.kind, 'upgrade')
assert.equal(six.range, '^6.34.0')

const seven = planChannelSelfUpgrade('7.33.0')
assert.equal(seven.kind, 'upgrade')
assert.equal(seven.minimum, '7.34.0')

const eight = planChannelSelfUpgrade('8.0.0')
assert.equal(eight.kind, 'current')

const nine = planChannelSelfUpgrade('9.1.0')
assert.equal(nine.kind, 'current')

const oldMajor = planChannelSelfUpgrade('4.17.0')
assert.equal(oldMajor.kind, 'major-required')

assert.equal(planChannelSelfUpgrade(null).kind, 'missing')
assert.equal(planChannelSelfUpgrade('not-a-version').kind, 'unparsed')

assert.deepEqual(
  listPackageJsonPaths('apps/one/package.json, apps/two/package.json'),
  ['apps/one/package.json', 'apps/two/package.json'],
)
assert.equal(packageJsonInstallDir('apps/one/package.json', '/repo'), dirname(resolve('/repo', 'apps/one/package.json')))

console.log('channel-self upgrade plan ok')
