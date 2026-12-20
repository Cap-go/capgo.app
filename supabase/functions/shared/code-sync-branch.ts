const BRANCH_CHARS_RE = /^[\w./-]{1,200}$/

export function parseBranch(input: unknown): string | null {
  if (input === undefined || input === null || input === '')
    return 'main'
  if (typeof input !== 'string')
    return null
  const branch = input.trim()
  if (!BRANCH_CHARS_RE.test(branch))
    return null
  if (branch === '@' || branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.'))
    return null
  if (branch.includes('..') || branch.includes('//'))
    return null
  return branch.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock')) ? branch : null
}
