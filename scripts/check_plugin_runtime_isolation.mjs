/**
 * Fail if plugin_runtime imports any sibling _backend module outside itself,
 * or if the CF plugin worker imports non-plugin_runtime backend code.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const runtimeRoot = resolve(root, 'backend/functions/_backend/plugin_runtime')
const pluginEntries = ['index.ts', 'near.ts', 'nearAnswer.ts'].map(file => resolve(root, 'cloudflare_workers/plugin', file))
const backendRoot = resolve(root, 'backend/functions/_backend')

const errors = []

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory())
      walk(abs, out)
    else if (entry.name.endsWith('.ts'))
      out.push(abs)
  }
  return out
}

function resolveImport(from, spec) {
  if (!spec.startsWith('.'))
    return null
  const base = resolve(dirname(from), spec)
  for (const cand of [base, `${base}.ts`, `${base}.js`, join(base, 'index.ts')]) {
    if (existsSync(cand) && cand.endsWith('.ts'))
      return cand
  }
  return null
}

function collectImports(file) {
  const text = readFileSync(file, 'utf8')
  const specs = []
  const re = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g
  let m
  while ((m = re.exec(text)))
    specs.push(m[1])
  return specs
}

const runtimeFiles = walk(runtimeRoot)
if (runtimeFiles.length === 0) {
  console.error(`plugin_runtime isolation check scanned 0 files under ${relative(root, runtimeRoot)}`)
  process.exit(1)
}

let scannedImports = 0

for (const file of runtimeFiles) {
  for (const spec of collectImports(file)) {
    scannedImports++
    const resolved = resolveImport(file, spec)
    if (!resolved)
      continue
    if (resolved.startsWith(`${backendRoot}/`) && !resolved.startsWith(`${runtimeRoot}/`)) {
      errors.push(`${relative(root, file)} imports ${relative(root, resolved)} (outside plugin_runtime)`)
    }
  }
}

for (const pluginEntry of pluginEntries) {
  for (const spec of collectImports(pluginEntry)) {
    scannedImports++
    const resolved = resolveImport(pluginEntry, spec)
    if (!resolved)
      continue
    if (resolved.startsWith(`${backendRoot}/`) && !resolved.startsWith(`${runtimeRoot}/`)) {
      errors.push(`${relative(root, pluginEntry)} imports ${relative(root, resolved)} (must use plugin_runtime only)`)
    }
  }
}

if (errors.length) {
  console.error('plugin_runtime isolation check failed:\n')
  for (const err of errors)
    console.error(`- ${err}`)
  process.exit(1)
}

console.log(`plugin_runtime isolation check passed (${runtimeFiles.length} runtime files, ${scannedImports} imports)`)
