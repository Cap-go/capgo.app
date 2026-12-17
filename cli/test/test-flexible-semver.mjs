#!/usr/bin/env node

import nodeAssert from 'node:assert/strict'
import { increment, format } from '@std/semver'
import { CliUserError } from '../src/shared/cli-user-error.ts'
import { fixSemver, parseFlexibleSemver } from '../src/shared/semver.ts'

let testsPassed = 0
let testsFailed = 0

async function test(name, fn) {
  try {
    await fn()
    console.log(`✅ ${name}`)
    testsPassed++
  }
  catch (error) {
    console.error(`❌ ${name}`)
    console.error(`   ${error instanceof Error ? error.message : String(error)}`)
    testsFailed++
  }
}

console.log('🧪 Testing flexible semver helpers...\n')

await test('fixSemver pads short segments like the backend', () => {
  nodeAssert.equal(fixSemver('1'), '1.0.0')
  nodeAssert.equal(fixSemver('1.0'), '1.0.0')
  nodeAssert.equal(fixSemver('3.1'), '3.1.0')
  nodeAssert.equal(fixSemver('1.2.3'), '1.2.3')
})

await test('parseFlexibleSemver accepts documented cleanup examples', () => {
  nodeAssert.equal(format(parseFlexibleSemver('1.0', 'bundle')), '1.0.0')
  nodeAssert.equal(format(parseFlexibleSemver('3.1', 'bundle')), '3.1.0')
  nodeAssert.equal(format(parseFlexibleSemver('1.0', 'bundle')), '1.0.0')
})

await test('parseFlexibleSemver rejects garbage with CliUserError', () => {
  try {
    parseFlexibleSemver('not-a-version', 'bundle')
    throw new Error('expected throw')
  }
  catch (error) {
    nodeAssert.ok(error instanceof CliUserError)
    nodeAssert.match(error.message, /not valid semver/)
  }
})

await test('parseFlexibleSemver rejects reserved bundle names instead of mapping them to 0.0.0', () => {
  for (const reserved of ['unknown', 'builtin', ' unknown ']) {
    nodeAssert.throws(
      () => parseFlexibleSemver(reserved, 'bundle'),
      error => error instanceof CliUserError && /reserved bundle name/.test(error.message),
    )
  }
})

await test('bundle cleanup range log uses parsed semver without throwing on 1.0', () => {
  const bundle = '1.0'
  const bundleVersion = parseFlexibleSemver(bundle, 'bundle')
  const upper = format(increment(bundleVersion, 'major'))
  nodeAssert.equal(format(bundleVersion), '1.0.0')
  nodeAssert.equal(upper, '2.0.0')
})

console.log(`\n${testsPassed} passed, ${testsFailed} failed`)
process.exit(testsFailed > 0 ? 1 : 0)