const REPOSITORY_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/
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

export function trimTrailingSlashes(value: string): string {
  let end = value.length
  while (end > 0 && value[end - 1] === '/')
    end--
  return value.slice(0, end)
}

/** Accepts `owner/name`, `https://github.com/owner/name(.git)` and `git@github.com:owner/name.git`. */
export function parseRepository(input: unknown): string | null {
  if (typeof input !== 'string')
    return null
  let value = input.trim()
  value = trimTrailingSlashes(value.replace(/^git@github\.com:/i, '').replace(/^https?:\/\/(?:www\.)?github\.com\//i, ''))
  if (value.toLowerCase().endsWith('.git'))
    value = value.slice(0, -4)
  value = trimTrailingSlashes(value)
  if (!REPOSITORY_RE.test(value) || value.split('/').some(part => part === '.' || part === '..'))
    return null
  return value
}
