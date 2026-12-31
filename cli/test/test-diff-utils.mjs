#!/usr/bin/env node

import process from 'node:process'
import { diffLines } from '../src/build/onboarding/diff-utils.ts'

console.log('🧪 Testing diff-utils...\n')

let testsPassed = 0
let testsFailed = 0

async function test(name, fn) {
  try {
    console.log(`\n🔍 ${name}`)
    await fn()
    console.log(`✅ PASSED: ${name}`)
    testsPassed++
  }
  catch (error) {
    console.error(`❌ FAILED: ${name}`)
    console.error(`   Error: ${error.message}`)
    testsFailed++
  }
}

function assertDeepEquals(actual, expected, message) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e)
    throw new Error(message || `Expected ${e}, got ${a}`)
}

await test('new file (empty before) → every line is an addition', () => {
  const result = diffLines('', 'name: Capgo\non: workflow_dispatch')
  assertDeepEquals(result, [
    { kind: 'add', text: 'name: Capgo' },
    { kind: 'add', text: 'on: workflow_dispatch' },
  ])
})

await test('removed file (empty after) → every line is a deletion', () => {
  const result = diffLines('foo\nbar', '')
  assertDeepEquals(result, [
    { kind: 'del', text: 'foo' },
    { kind: 'del', text: 'bar' },
  ])
})

await test('identical files → all lines marked eq', () => {
  const result = diffLines('one\ntwo\nthree', 'one\ntwo\nthree')
  assertDeepEquals(result, [
    { kind: 'eq', text: 'one' },
    { kind: 'eq', text: 'two' },
    { kind: 'eq', text: 'three' },
  ])
})

await test('single-line replacement → del + add', () => {
  const result = diffLines('hello\nworld', 'hello\nthere')
  assertDeepEquals(result, [
    { kind: 'eq', text: 'hello' },
    { kind: 'del', text: 'world' },
    { kind: 'add', text: 'there' },
  ])
})

await test('insertion in the middle → context preserved', () => {
  const result = diffLines('a\nb\nc', 'a\nNEW\nb\nc')
  assertDeepEquals(result, [
    { kind: 'eq', text: 'a' },
    { kind: 'add', text: 'NEW' },
    { kind: 'eq', text: 'b' },
    { kind: 'eq', text: 'c' },
  ])
})

await test('deletion at the end', () => {
  const result = diffLines('a\nb\nc', 'a\nb')
  assertDeepEquals(result, [
    { kind: 'eq', text: 'a' },
    { kind: 'eq', text: 'b' },
    { kind: 'del', text: 'c' },
  ])
})

await test('empty strings (both sides) → empty result', () => {
  const result = diffLines('', '')
  assertDeepEquals(result, [])
})

await test('preserves trailing-newline split semantics', () => {
  // 'a\n' splits to ['a', ''] — both pieces flow through unchanged.
  const result = diffLines('a\n', 'a\n')
  assertDeepEquals(result, [
    { kind: 'eq', text: 'a' },
    { kind: 'eq', text: '' },
  ])
})

// Naive O(m*n) reference implementation matching the original LCS + unshift algorithm.
function naiveDiffLines(before, after) {
  const beforeLines = before.length === 0 ? [] : before.split('\n')
  const afterLines = after.length === 0 ? [] : after.split('\n')
  const m = beforeLines.length
  const n = afterLines.length
  if (m === 0)
    return afterLines.map(text => ({ kind: 'add', text }))
  if (n === 0)
    return beforeLines.map(text => ({ kind: 'del', text }))
  const lcs = []
  for (let i = 0; i <= m; i += 1)
    lcs.push(Array.from({ length: n + 1 }).fill(0))
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      if (beforeLines[i - 1] === afterLines[j - 1])
        lcs[i][j] = lcs[i - 1][j - 1] + 1
      else
        lcs[i][j] = Math.max(lcs[i - 1][j], lcs[i][j - 1])
    }
  }
  const out = []
  let i = m
  let j = n
  while (i > 0 && j > 0) {
    if (beforeLines[i - 1] === afterLines[j - 1]) {
      out.unshift({ kind: 'eq', text: beforeLines[i - 1] })
      i -= 1
      j -= 1
    }
    else if (lcs[i - 1][j] > lcs[i][j - 1]) {
      out.unshift({ kind: 'del', text: beforeLines[i - 1] })
      i -= 1
    }
    else {
      out.unshift({ kind: 'add', text: afterLines[j - 1] })
      j -= 1
    }
  }
  while (i > 0) {
    out.unshift({ kind: 'del', text: beforeLines[i - 1] })
    i -= 1
  }
  while (j > 0) {
    out.unshift({ kind: 'add', text: afterLines[j - 1] })
    j -= 1
  }
  return out
}

function makeRng(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function assertValidOptimalDiff(before, after, actual, ref) {
  const beforeLines = before.length === 0 ? [] : before.split('\n')
  const afterLines = after.length === 0 ? [] : after.split('\n')
  const reconstructedBefore = actual.filter(l => l.kind !== 'add').map(l => l.text)
  const reconstructedAfter = actual.filter(l => l.kind !== 'del').map(l => l.text)
  assertDeepEquals(reconstructedBefore, beforeLines, 'reconstructed before mismatch')
  assertDeepEquals(reconstructedAfter, afterLines, 'reconstructed after mismatch')

  const actualEq = actual.filter(l => l.kind === 'eq').length
  const refEq = ref.filter(l => l.kind === 'eq').length
  if (actualEq !== refEq)
    throw new Error(`Expected optimal LCS length ${refEq}, got ${actualEq}`)

  // Every changed hunk must place deletions before additions (- before +).
  for (let k = 1; k < actual.length; k += 1) {
    if (actual[k - 1].kind === 'add' && actual[k].kind === 'del')
      throw new Error(`Found add before del at index ${k}: ${JSON.stringify(actual.slice(k - 1, k + 1))}`)
  }
}

await test('insert-only, delete-only, and multi-hunk deterministic parity vs naive reference', () => {
  const cases = [
    ['a\nb\nc\nd', 'x\na\nb\ny\nc\nd\nz'], // insert-only
    ['x\na\nb\ny\nc\nd\nz', 'a\nb\nc\nd'], // delete-only
    ['h1\nh2\nold1\nold2\nmid\nold3\nt1\nt2', 'h1\nh2\nnew1\nmid\nnew2\nnew3\nt1\nt2'], // multi-hunk
    ['same1\nsame2\nA\nB\nC\nsame3', 'same1\nsame2\nX\nY\nsame3'], // del before add tie-breaking
    ['only-before', 'only-after'],
    ['a\nb\nc', 'a\nb\nc'],
  ]
  for (const [before, after] of cases) {
    const actual = diffLines(before, after)
    const ref = naiveDiffLines(before, after)
    assertDeepEquals(actual, ref, `Mismatch for ${JSON.stringify([before, after])}`)
  }
})

await test('randomized parity vs naive reference (200 unique-line diffs)', () => {
  const rng = makeRng(0xC0FFEE)
  let uniqueLineCounter = 0
  for (let trial = 0; trial < 200; trial += 1) {
    const baseLen = Math.floor(rng() * 60)
    const base = Array.from({ length: baseLen }, () => `line_${uniqueLineCounter++}`)
    const mod = []
    for (let i = 0; i < base.length; i += 1) {
      const r = rng()
      if (r < 0.15) {
        // delete line
        continue
      }
      if (r < 0.30) {
        // replace line
        mod.push(`edited_${uniqueLineCounter++}`)
        continue
      }
      if (r < 0.42) {
        // insert before line
        mod.push(`ins_${uniqueLineCounter++}`)
      }
      mod.push(base[i])
    }
    if (rng() < 0.25)
      mod.push(`tail_${uniqueLineCounter++}`)

    const before = base.join('\n')
    const after = mod.join('\n')
    const actual = diffLines(before, after)
    const ref = naiveDiffLines(before, after)
    assertDeepEquals(actual, ref, `Unique-line randomized trial ${trial} diverged`)
  }
})

await test('randomized small-alphabet diffs (200 trials: optimality, - before +, and exact middle parity)', () => {
  const rng = makeRng(0xBEEF42)
  const alphabet = ['a', 'b', 'c', 'd', 'e']
  for (let trial = 0; trial < 200; trial += 1) {
    const m = Math.floor(rng() * 35)
    const n = Math.floor(rng() * 35)
    const beforeArr = Array.from({ length: m }, () => alphabet[Math.floor(rng() * alphabet.length)])
    const afterArr = Array.from({ length: n }, () => alphabet[Math.floor(rng() * alphabet.length)])
    const before = beforeArr.join('\n')
    const after = afterArr.join('\n')
    const actual = diffLines(before, after)
    const ref = naiveDiffLines(before, after)

    assertValidOptimalDiff(before, after, actual, ref)

    // When there is no common prefix or suffix, our DP + backtrack must be
    // 100% bit-for-bit identical to the naive reference (including all tie-breaks).
    const noPrefix = m === 0 || n === 0 || beforeArr[0] !== afterArr[0]
    const noSuffix = m === 0 || n === 0 || beforeArr[m - 1] !== afterArr[n - 1]
    if (noPrefix && noSuffix)
      assertDeepEquals(actual, ref, `Small-alphabet middle parity trial ${trial} diverged`)
  }
})

await test('large 1,000-line single-edit diff matches naive reference and runs fast', () => {
  const base = Array.from({ length: 1000 }, (_, i) => `workflow_line_${i}: value_${i}`)
  const mod = [...base]
  mod[500] = 'workflow_line_500: UPDATED_VALUE'
  const before = base.join('\n')
  const after = mod.join('\n')

  const t0 = performance.now()
  const actual = diffLines(before, after)
  const elapsedMs = performance.now() - t0
  const ref = naiveDiffLines(before, after)

  assertDeepEquals(actual, ref)
  if (elapsedMs > 50)
    throw new Error(`Expected 1,000-line single-edit diff < 50ms, took ${elapsedMs.toFixed(2)}ms`)
})

if (testsFailed > 0) {
  console.error(`\n❌ ${testsFailed} test(s) failed`)
  process.exit(1)
}
console.log(`\n✅ diff-utils tests passed (${testsPassed})`)
