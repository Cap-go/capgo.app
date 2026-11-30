/**
 * Keep the repository light to clone.
 *
 * Fails when the net diff of a pull request (base...HEAD) adds or changes:
 * - any file under docs/pr-screenshots/ other than its README.md. PR screenshots are
 *   committed on the PR branch, embedded by commit SHA, then removed before merge.
 *   The SHA link keeps working after the merge because GitHub keeps PR commits.
 * - a media or archive file over MAX_BYTES outside fastlane/ (store assets).
 *
 * Every file merged into main stays in every full clone forever, so heavy files
 * must not reach main.
 *
 * Usage: node scripts/check-repo-weight.ts [base-ref]  (default: origin/main)
 */
import { execFileSync } from 'node:child_process'
import process from 'node:process'

const MAX_BYTES = 1024 * 1024
const SCREENSHOT_DIR = 'docs/pr-screenshots/'
const ALLOWED_HEAVY_PREFIXES = ['fastlane/']
const HEAVY_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?|mp4|mov|webm|mkv|avi|mp3|wav|ogg|flac|pdf|zip|tgz|gz|7z|rar|tar|p12|ipa|apk|aab)$/i

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

const base = process.argv[2] || 'origin/main'
const changed = git(['diff', '--name-only', '--diff-filter=AMR', '-z', `${base}...HEAD`])
  .split('\0')
  .filter(Boolean)

const errors: string[] = []
for (const path of changed) {
  if (path.startsWith(SCREENSHOT_DIR) && path !== `${SCREENSHOT_DIR}README.md`) {
    errors.push(`${path}: PR screenshots must not be merged. Embed them by commit SHA, then remove them from the branch (see docs/pr-screenshots/README.md).`)
    continue
  }
  if (!HEAVY_EXTENSIONS.test(path) || ALLOWED_HEAVY_PREFIXES.some(prefix => path.startsWith(prefix)))
    continue
  const size = Number(git(['cat-file', '-s', `HEAD:${path}`]).trim())
  if (size > MAX_BYTES)
    errors.push(`${path}: ${(size / 1024 / 1024).toFixed(1)} MiB is over the ${MAX_BYTES / 1024 / 1024} MiB limit for media files. Compress it or host it outside the repository.`)
}

if (errors.length > 0) {
  console.error('Repository weight check failed:')
  for (const error of errors)
    console.error(`- ${error}`)
  process.exit(1)
}
console.log(`Repository weight check passed (${changed.length} changed files).`)
