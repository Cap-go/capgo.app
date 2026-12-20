// Vendors the public Cap-go/capgo-skills library into vendor/capgo-skills so the MCP servers can publish it.
// Usage: bun scripts/sync-capgo-skills.ts [path-to-capgo-skills-checkout | --ref <git-ref>]
// Without arguments it clones the default branch of https://github.com/Cap-go/capgo-skills.
// Review the resulting diff before committing: every vendored file becomes a public MCP resource.
import { execFileSync } from 'node:child_process'
import { cp, lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPOSITORY = 'https://github.com/Cap-go/capgo-skills'
const root = fileURLToPath(new URL('..', import.meta.url))
const target = join(root, 'vendor/capgo-skills')

const args = process.argv.slice(2)
const refIndex = args.indexOf('--ref')
const ref = refIndex >= 0 ? args[refIndex + 1] : undefined
const localPath = refIndex >= 0 ? undefined : args[0]

let checkout: string
let cleanup: string | undefined
if (localPath) {
  checkout = resolve(localPath)
}
else {
  cleanup = await mkdtemp(join(tmpdir(), 'capgo-skills-'))
  checkout = join(cleanup, 'repo')
  execFileSync('git', ['clone', '--quiet', '--depth', '1', ...(ref ? ['--branch', ref] : []), REPOSITORY, checkout], { stdio: 'inherit' })
}

try {
  const commit = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const skillsDir = join(checkout, 'skills')
  const names = (await readdir(skillsDir, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  for (const name of names) {
    if ((await lstat(join(skillsDir, name))).isSymbolicLink())
      throw new Error(`Skill symlinks are not vendored: ${name}`)
  }
  await rm(target, { recursive: true, force: true })
  for (const name of names)
    await cp(join(skillsDir, name), join(target, 'skills', name), { recursive: true, verbatimSymlinks: true })
  await cp(join(checkout, 'LICENSE'), join(target, 'LICENSE'))
  await writeFile(join(target, 'source.json'), `${JSON.stringify({ repository: REPOSITORY, commit, skills: names.length }, null, 2)}\n`)
  console.log(`Vendored ${names.length} skills from ${REPOSITORY} at ${commit}. Run bun run generate:mcp-skills next.`)
}
finally {
  if (cleanup)
    await rm(cleanup, { recursive: true, force: true })
}
