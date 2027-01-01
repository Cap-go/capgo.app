/**
 * Line-by-line diff utilities for the workflow-file preview viewer.
 *
 * Strips matching leading/trailing lines in O(m + n), then runs longest-common-
 * subsequence only on the narrowed middle slice using a single flat Uint32Array
 * and push+reverse backtracking (no O(N²) unshift).
 */

export type DiffKind = 'add' | 'del' | 'eq'

export interface DiffLine {
  kind: DiffKind
  text: string
}

// Cap the flat DP table at 64M uint32 entries (256 MB) so pathological huge
// completely-different inputs degrade cleanly instead of exhausting memory or
// overflowing typed-array bounds.
const MAX_LCS_CELLS = 64_000_000

/**
 * Compute a line-level diff between `before` and `after`.
 *
 * Returns an ordered list of lines where:
 *   - `kind: 'eq'`  → present in both, unchanged
 *   - `kind: 'add'` → present only in `after` (will be added by the write)
 *   - `kind: 'del'` → present only in `before` (will be removed by the write)
 *
 * When `before` is the empty string, every line in `after` is returned as
 * `add` — the natural "new file" rendering.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const beforeLines = before.length === 0 ? [] : before.split('\n')
  const afterLines = after.length === 0 ? [] : after.split('\n')

  const m = beforeLines.length
  const n = afterLines.length

  // Fast path: new file → everything is an addition.
  if (m === 0)
    return afterLines.map(text => ({ kind: 'add', text }))
  // Fast path: file being deleted → everything is a deletion.
  if (n === 0)
    return beforeLines.map(text => ({ kind: 'del', text }))

  // Strip matching leading lines first.
  const minLen = m < n ? m : n
  let prefix = 0
  while (prefix < minLen && beforeLines[prefix] === afterLines[prefix])
    prefix += 1

  // Fast path: identical files.
  if (prefix === m && prefix === n)
    return beforeLines.map(text => ({ kind: 'eq', text }))

  // Strip matching trailing lines from the remaining range.
  const maxSuffix = minLen - prefix
  let suffix = 0
  while (
    suffix < maxSuffix
    && beforeLines[m - 1 - suffix] === afterLines[n - 1 - suffix]
  ) {
    suffix += 1
  }

  const midM = m - prefix - suffix
  const midN = n - prefix - suffix

  const out: DiffLine[] = []
  for (let k = 0; k < prefix; k += 1)
    out.push({ kind: 'eq', text: beforeLines[k] })

  if (midM === 0) {
    for (let k = 0; k < midN; k += 1)
      out.push({ kind: 'add', text: afterLines[prefix + k] })
  }
  else if (midN === 0) {
    for (let k = 0; k < midM; k += 1)
      out.push({ kind: 'del', text: beforeLines[prefix + k] })
  }
  else if ((midM + 1) * (midN + 1) > MAX_LCS_CELLS) {
    // Safe fallback for extreme diffs: emit deletions before additions.
    for (let k = 0; k < midM; k += 1)
      out.push({ kind: 'del', text: beforeLines[prefix + k] })
    for (let k = 0; k < midN; k += 1)
      out.push({ kind: 'add', text: afterLines[prefix + k] })
  }
  else {
    // Standard LCS table on the narrowed middle slice using a single flat buffer.
    const cols = midN + 1
    const lcs = new Uint32Array((midM + 1) * cols)
    for (let i = 1; i <= midM; i += 1) {
      const bLine = beforeLines[prefix + i - 1]
      const rowOffset = i * cols
      const prevRowOffset = (i - 1) * cols
      for (let j = 1; j <= midN; j += 1) {
        if (bLine === afterLines[prefix + j - 1]) {
          lcs[rowOffset + j] = lcs[prevRowOffset + j - 1] + 1
        }
        else {
          const up = lcs[prevRowOffset + j]
          const left = lcs[rowOffset + j - 1]
          lcs[rowOffset + j] = up >= left ? up : left
        }
      }
    }

    // Backtrack from (midM, midN) accumulating in reverse, then copy reversed into `out`.
    const mid: DiffLine[] = []
    let i = midM
    let j = midN
    while (i > 0 && j > 0) {
      if (beforeLines[prefix + i - 1] === afterLines[prefix + j - 1]) {
        mid.push({ kind: 'eq', text: beforeLines[prefix + i - 1] })
        i -= 1
        j -= 1
      }
      // Tie-breaker: prefer the add path when LCS values are equal. Combined
      // with reverse assembly into `out`, this puts deletions BEFORE additions
      // in the visible output (matching `diff -u` / git diff).
      else if (lcs[(i - 1) * cols + j] > lcs[i * cols + j - 1]) {
        mid.push({ kind: 'del', text: beforeLines[prefix + i - 1] })
        i -= 1
      }
      else {
        mid.push({ kind: 'add', text: afterLines[prefix + j - 1] })
        j -= 1
      }
    }
    while (i > 0) {
      mid.push({ kind: 'del', text: beforeLines[prefix + i - 1] })
      i -= 1
    }
    while (j > 0) {
      mid.push({ kind: 'add', text: afterLines[prefix + j - 1] })
      j -= 1
    }

    for (let k = mid.length - 1; k >= 0; k -= 1)
      out.push(mid[k])
  }

  for (let k = m - suffix; k < m; k += 1)
    out.push({ kind: 'eq', text: beforeLines[k] })

  return out
}
