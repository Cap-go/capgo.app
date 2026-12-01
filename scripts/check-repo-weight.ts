/**
 * Keep the repository light to clone.
 *
 * Fails when the net diff of a pull request (base...HEAD) adds or changes:
 * - any file under docs/pr-screenshots/. PR screenshots go to Cap-go/pr-screenshots
 *   (bun scripts/upload-pr-screenshots.ts), store images to the
 *   fastlane/store-assets submodule (Cap-go/capgo-store-assets).
 * - a media or archive file over MAX_BYTES.
 * - a PNG outside the places where a platform requires PNG (native app icons,
 *   favicons and PWA icons, @capacitor/assets sources, plugin logos, the invoice
 *   PDF logo). Use WebP or SVG instead.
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
const HEAVY_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?|mp4|mov|webm|mkv|avi|mp3|wav|ogg|flac|pdf|zip|tgz|gz|7z|rar|tar|p12|ipa|apk|aab)$/i
// Platforms that only accept PNG: Android/iOS app icons, browsers (favicon, apple-touch-icon,
// PWA manifest), @capacitor/assets sources, AI plugin manifests and the invoice PDF renderer.
const PNG_ALLOWED = /^(?:android\/|ios\/|assets\/(?:icon-[a-z]+|splash(?:-dark)?)\.png$|assets\/plugin\/|public\/(?:favicon(?:-[a-z]+)?|pwa(?:-[a-z]+)?-\d+x\d+)\.png$|public\/invoice\/)/

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

const base = process.argv[2] || 'origin/main'
const changed = git(['diff', '--name-only', '--diff-filter=AMR', '-z', `${base}...HEAD`])
  .split('\0')
  .filter(Boolean)

const errors: string[] = []
for (const path of changed) {
  if (path.startsWith(SCREENSHOT_DIR)) {
    errors.push(`${path}: PR screenshots belong in Cap-go/pr-screenshots. Upload with bun scripts/upload-pr-screenshots.ts <pr-number> <file> and embed the printed URL.`)
    continue
  }
  if (/\.png$/i.test(path) && !PNG_ALLOWED.test(path)) {
    errors.push(`${path}: PNG files are not allowed here. Use WebP (cwebp -q 90 in.png -o out.webp) or SVG. Screenshots go to Cap-go/pr-screenshots, store and marketing images to the fastlane/store-assets submodule.`)
    continue
  }
  if (!HEAVY_EXTENSIONS.test(path))
    continue
  const size = Number(git(['cat-file', '-s', `HEAD:${path}`]).trim())
  if (size > MAX_BYTES)
    errors.push(`${path}: ${(size / 1024 / 1024).toFixed(1)} MiB is over the ${MAX_BYTES / 1024 / 1024} MiB limit for media files. Compress it, or store it in Cap-go/pr-screenshots or the fastlane/store-assets submodule.`)
}

if (errors.length > 0) {
  console.error('Repository weight check failed:')
  for (const error of errors)
    console.error(`- ${error}`)
  process.exit(1)
}
console.log(`Repository weight check passed (${changed.length} changed files).`)
