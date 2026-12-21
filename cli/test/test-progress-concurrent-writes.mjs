#!/usr/bin/env node
// Overlapping progress writes and reads must all succeed. On Windows a rename
// onto a file that another handle has open fails with EPERM/EBUSY, which used
// to abort the Android onboarding when two writes raced.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { loadAndroidProgress, saveAndroidProgress } = await import('../src/build/onboarding/android/progress.ts')

const baseDir = await mkdtemp(join(tmpdir(), 'capgo-progress-'))
const appId = 'com.example.app'
try {
  await saveAndroidProgress(appId, { appId, completedSteps: {}, n: -1 }, baseDir)
  const results = await Promise.allSettled(Array.from({ length: 60 }, (_, n) =>
    n % 2 === 0
      ? saveAndroidProgress(appId, { appId, completedSteps: {}, n }, baseDir)
      : loadAndroidProgress(appId, baseDir)))
  const failures = results.filter(r => r.status === 'rejected').map(r => String(r.reason))
  assert.deepEqual(failures, [], `concurrent progress writes/reads failed: ${failures.join(' | ')}`)
  const final = await loadAndroidProgress(appId, baseDir)
  assert.equal(final?.appId, appId, 'progress file is still valid JSON after the race')
}
finally {
  await rm(baseDir, { recursive: true, force: true })
}

console.log('✅ concurrent Android onboarding progress writes and reads all succeed')
