#!/usr/bin/env node
// Overlapping progress writes and reads must all succeed. On Windows a rename
// onto a file that another handle has open fails with EPERM/EBUSY, which used
// to abort the Android onboarding when two writes raced.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { deleteAndroidProgress, loadAndroidProgress, saveAndroidProgress } = await import('../src/build/onboarding/android/progress.ts')
const { runInPathOrder, writeFileAtomic } = await import('../src/utils/safeWrites.ts')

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
  // Each read is issued right after a save and must see exactly that save: a
  // missing or older file would make the wizard resume from stale progress.
  const staleReads = results.flatMap((r, n) => n % 2 === 1 && r.value?.n !== n - 1 ? [`read ${n} saw ${r.value?.n}`] : [])
  assert.deepEqual(staleReads, [], 'every read sees the save issued just before it')
  const final = await loadAndroidProgress(appId, baseDir)
  assert.equal(final?.n, 58, 'the last save issued is the one left on disk')

  // A wipe issued after a save must win, so a restart never resumes old progress.
  await Promise.all([
    saveAndroidProgress(appId, { appId, completedSteps: {}, n: 99 }, baseDir),
    deleteAndroidProgress(appId, baseDir),
  ])
  assert.equal(await loadAndroidProgress(appId, baseDir), null, 'a wipe queued behind a save leaves no progress file')

  // Writes to one path commit in the order writeFileAtomic was called.
  const ordered = join(baseDir, 'ordered.json')
  await Promise.all(Array.from({ length: 30 }, (_, n) => writeFileAtomic(ordered, String(n))))
  assert.equal(await readFile(ordered, 'utf8'), '29', 'the last write issued is the one left on disk')

  // An ordered step may write the same path without waiting on itself.
  await runInPathOrder(ordered, () => writeFileAtomic(ordered, 'nested'))
  assert.equal(await readFile(ordered, 'utf8'), 'nested', 'writeFileAtomic inside runInPathOrder on the same path completes')
}
finally {
  await rm(baseDir, { recursive: true, force: true })
}

console.log('✅ concurrent Android onboarding progress writes and reads all succeed')
