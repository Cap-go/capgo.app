#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import ts from 'typescript'

console.log('🧪 Testing bundle integrity...\n')

// Helper to check bundle content
const bundlePath = './dist/index.js'
const sdkPath = './dist/src/sdk.js'

if (!existsSync(bundlePath)) {
  console.error('❌ dist/index.js not found. Run build first.')
  process.exit(1)
}

const cliDistJsFiles = readdirSync('./dist')
  .filter(name => name.endsWith('.js'))
  .sort()
  .map(name => ({ name, path: join('./dist', name), content: readFileSync(join('./dist', name), 'utf-8') }))
const bundleContent = cliDistJsFiles.map(file => file.content).join('\n')
const sdkContent = existsSync(sdkPath) ? readFileSync(sdkPath, 'utf-8') : null
const metaPath = './meta.json'
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf-8')) : null

// Test 1: Check if semver package is excluded from bundle (check for semver-specific exports)
console.log('1️⃣  Checking if semver package is excluded from bundle...')
// The full semver package has characteristic exports like SEMVER_SPEC_VERSION
// Our stub doesn't have this - checking that the real semver package isn't bundled
if (bundleContent.includes('SEMVER_SPEC_VERSION') || bundleContent.includes('node_modules/semver')) {
  console.error('❌ Found semver package content in bundle')
  process.exit(1)
}
else {
  console.log('✅ semver package successfully excluded from bundle')
}

// Test 2: Check bundle size
console.log('\n2️⃣  Checking bundle sizes...')
const cliEntrySize = meta?.outputs?.['dist/index.js']?.bytes ?? statSync(bundlePath).size
const cliSize = cliDistJsFiles.reduce((sum, file) => sum + statSync(file.path).size, 0)
const sdkSize = existsSync(sdkPath) ? (meta?.outputs?.['dist/src/sdk.js']?.bytes ?? statSync(sdkPath).size) : 0
console.log(`   CLI entry (dist/index.js): ${(cliEntrySize / 1024).toFixed(2)} KB`)
console.log(`   CLI total (${cliDistJsFiles.length} JS files): ${(cliSize / 1024).toFixed(2)} KB`)
if (sdkSize > 0) {
  console.log(`   SDK bundle: ${(sdkSize / 1024).toFixed(2)} KB`)
  console.log(`   Total: ${((cliSize + sdkSize) / 1024).toFixed(2)} KB`)
}
else {
  console.log(`   Total: ${(cliSize / 1024).toFixed(2)} KB`)
}
console.log('✅ Bundle sizes calculated')

// Test 3: Check if @capacitor/cli is in bundle (by checking for capacitor-specific code)
console.log('\n3️⃣  Checking if @capacitor/cli dependencies are present...')
// Check for capacitor config reading functionality which is core to @capacitor/cli
if (bundleContent.includes('@capacitor/cli') || bundleContent.includes('capacitor.config')) {
  console.log('✅ @capacitor/cli functionality found in bundle')
}
else {
  console.error('❌ @capacitor/cli not found in bundle - this might break functionality')
  process.exit(1)
}

// Test 4: Verify stub-semver namespace is used
console.log('\n4️⃣  Verifying semver stub is in place...')
if (bundleContent.includes('Stub for semver package')) {
  console.log('✅ semver stub found in bundle')
}
else {
  console.warn('⚠️  semver stub comment not found - this is expected if minified')
}

// Test 5: Check for @std/semver (which we DO use)
console.log('\n5️⃣  Checking if @std/semver is present (we use this)...')
// @std/semver has specific function implementations we can check for
if (bundleContent.includes('parseRange') || bundleContent.includes('satisfies')) {
  console.log('✅ @std/semver functionality found in bundle')
}
else {
  console.error('❌ @std/semver not found - this will break version parsing!')
  process.exit(1)
}

// Test 6: Verify only type definitions in dist/src (except sdk.js)
console.log('\n6️⃣  Checking dist/src structure...')
function getJsFiles(dir) {
  const files = []
  if (!existsSync(dir)) return files
  for (const item of readdirSync(dir)) {
    const fullPath = join(dir, item)
    const stat = statSync(fullPath)
    if (stat.isDirectory()) {
      files.push(...getJsFiles(fullPath))
    }
    else if (item.endsWith('.js') && !item.endsWith('sdk.js')) {
      files.push(fullPath)
    }
  }
  return files
}
const jsFiles = getJsFiles('./dist/src')
if (jsFiles.length > 0) {
  console.warn(`⚠️  Found ${jsFiles.length} unexpected JS files in dist/src:`)
  jsFiles.slice(0, 3).forEach(f => console.warn(`   - ${f}`))
}
else {
  console.log('✅ No unexpected compiled JS files in dist/src')
}

// Test 7: CRITICAL - Check for hardcoded CI build paths (bun/esbuild __dirname issue)
// See: https://github.com/oven-sh/bun/issues/4216
console.log('\n7️⃣  Checking for hardcoded CI build paths (CRITICAL)...')
const ciPathPatterns = [
  /\/home\/runner\/work\//g, // GitHub Actions Linux
  /\/Users\/runner\//g, // GitHub Actions macOS
  /C:\\\\actions-runner\\\\/g, // GitHub Actions Windows
  /\/opt\/actions-runner\//g, // Self-hosted runners
  /\/github\/workspace\//g, // GitHub container actions
]

const checkHardcodedPaths = (label, content) => {
  let found = false
  for (const pattern of ciPathPatterns) {
    const matches = content.match(pattern)
    if (matches) {
      console.error(`❌ CRITICAL: Found hardcoded CI path in ${label}: ${matches[0]}`)
      console.error('   This will cause "ENOENT: no such file or directory" errors for users!')
      console.error('   The __dirname fix in build.mjs is not working correctly.')
      found = true
    }
  }
  return found
}

let foundHardcodedPaths = false
foundHardcodedPaths = checkHardcodedPaths('CLI bundle', bundleContent) || foundHardcodedPaths
if (sdkContent) {
  foundHardcodedPaths = checkHardcodedPaths('SDK bundle', sdkContent) || foundHardcodedPaths
}

if (foundHardcodedPaths) {
  process.exit(1)
}
else {
  console.log('✅ No hardcoded CI paths found in bundles')
}

// Test 8: Verify import.meta.url is used for runtime path resolution
console.log('\n8️⃣  Checking for runtime path resolution (import.meta.url)...')
if (bundleContent.includes('import.meta.url')) {
  console.log('✅ import.meta.url found - paths will be resolved at runtime')
}
else {
  console.error('❌ import.meta.url not found - path resolution may fail')
  console.error('   The fixCapacitorCliDirname plugin should inject this.')
  process.exit(1)
}

// Test 9: Verify every relative chunk import in dist/*.js resolves on disk and dist/src/sdk.js loads cleanly
console.log('\n9️⃣  Checking split chunk import integrity and SDK loading...')
let relativeImportCount = 0
const brokenChunkImports = []
const staticChunkDeps = new Map()
const dynamicChunkDeps = new Map()

function collectRelativeImportsFromAst(fileName, source) {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const staticSet = new Set()
  const dynamicSet = new Set()
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      && node.moduleSpecifier.text.startsWith('.')) {
      staticSet.add(node.moduleSpecifier.text)
    }
    else if (ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length >= 1 && ts.isStringLiteral(node.arguments[0])
      && node.arguments[0].text.startsWith('.')) {
      dynamicSet.add(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { staticImports: [...staticSet], dynamicImports: [...dynamicSet] }
}

for (const file of cliDistJsFiles) {
  const source = file.content.replace(/^#!.*\n/, '')
  const { staticImports, dynamicImports } = collectRelativeImportsFromAst(file.name, source)
  const allRelative = new Set([...staticImports, ...dynamicImports])
  for (const spec of allRelative) {
    relativeImportCount++
    if (!existsSync(resolve('./dist', spec))) {
      brokenChunkImports.push(`${file.name} -> ${spec}`)
    }
  }
  dynamicChunkDeps.set(file.name, dynamicImports)
  staticChunkDeps.set(file.name, staticImports.filter(spec => !dynamicImports.includes(spec)))
}

if (brokenChunkImports.length > 0) {
  console.error(`❌ Found ${brokenChunkImports.length} broken relative chunk import(s) in dist/*.js:`)
  for (const entry of brokenChunkImports.slice(0, 10))
    console.error(`   - ${entry}`)
  process.exit(1)
}

if (!existsSync(sdkPath)) {
  console.error('❌ dist/src/sdk.js not found. Run build first.')
  process.exit(1)
}
const sdkRelativeImports = ts.preProcessFile(sdkContent, true, true).importedFiles
  .map(imp => imp.fileName)
  .filter(spec => spec.startsWith('.'))
if (sdkRelativeImports.length > 0) {
  console.error(`❌ dist/src/sdk.js must be self-contained, but has relative imports: ${sdkRelativeImports.join(', ')}`)
  process.exit(1)
}
const sdkModule = await import(pathToFileURL(resolve(sdkPath)).href)
if (typeof sdkModule.CapgoSDK !== 'function') {
  console.error('❌ dist/src/sdk.js loaded without a valid CapgoSDK export')
  process.exit(1)
}
console.log(`✅ All ${relativeImportCount} relative chunk imports across ${cliDistJsFiles.length} dist/*.js files resolve on disk and dist/src/sdk.js loads cleanly`)

// Test 10: Verify all 3 background worker entrypoints exist and load cleanly in worker_threads
console.log('\n🔟 Checking background worker entrypoints load cleanly...')
const workerEntries = [
  {
    name: 'onboarding-worker.js',
    workerData: { cwd: '/nonexistent-capgo-bundle-check', command: 'app list', apikey: '' },
  },
  {
    name: 'notify-app-ready-worker.js',
    workerData: {
      project: { dir: '/nonexistent-capgo-bundle-check', workspaceRoot: '/nonexistent-capgo-bundle-check', appId: 'com.example.bundlecheck' },
      apiHost: 'https://api.capgo.app',
      apikey: '',
      command: 'app list',
      attemptId: '00000000-0000-4000-8000-000000000000',
    },
  },
  {
    name: 'updater-installed-worker.js',
    workerData: {
      project: { dir: '/nonexistent-capgo-bundle-check', workspaceRoot: '/nonexistent-capgo-bundle-check', appId: 'com.example.bundlecheck' },
      apiHost: 'https://api.capgo.app',
      apikey: '',
      command: 'app list',
      attemptId: '00000000-0000-4000-8000-000000000000',
    },
  },
]

for (const entry of workerEntries) {
  const workerFile = resolve('./dist', entry.name)
  if (!existsSync(workerFile)) {
    console.error(`❌ Missing worker entrypoint: dist/${entry.name}`)
    process.exit(1)
  }
  await new Promise((resolveWorker, rejectWorker) => {
    const worker = new Worker(pathToFileURL(workerFile), {
      workerData: entry.workerData,
      stdout: true,
      stderr: true,
    })
    const timeout = setTimeout(() => {
      worker.terminate().catch(() => {})
      rejectWorker(new Error(`dist/${entry.name} timed out while loading`))
    }, 10_000)
    worker.once('error', (err) => {
      clearTimeout(timeout)
      rejectWorker(new Error(`dist/${entry.name} errored: ${err.message}`))
    })
    worker.once('exit', (code) => {
      clearTimeout(timeout)
      if (code !== 0)
        rejectWorker(new Error(`dist/${entry.name} exited with code ${code}`))
      else
        resolveWorker()
    })
  })
}
console.log(`✅ All ${workerEntries.length} worker entrypoints loaded and exited cleanly`)

// Test 11: Verify long-running `capgo mcp` entry chunks have no mid-session dynamic imports on MCP tool paths
console.log('\n1️⃣1️⃣  Checking `capgo mcp` chunk graph for mid-session dynamic imports...')
const indexContent = readFileSync(bundlePath, 'utf-8')
const mcpActionMatch = indexContent.match(/command\(["']mcp["']\)[\s\S]*?\.action\(async\s*\(\)\s*=>\s*\{([\s\S]*?)\}\)/)
if (!mcpActionMatch) {
  console.error('❌ Could not locate mcp command action in dist/index.js')
  process.exit(1)
}
const mcpSeedChunks = collectRelativeImportsFromAst('mcp-action.js', mcpActionMatch[1]).dynamicImports.map(spec => spec.replace(/^\.\//, ''))
if (mcpSeedChunks.length === 0) {
  console.error('❌ Could not resolve MCP seed chunks from dist/index.js')
  process.exit(1)
}
for (const seed of mcpSeedChunks) {
  const seedDynamics = dynamicChunkDeps.get(seed) ?? []
  if (seedDynamics.length > 0) {
    console.error(`❌ MCP entry chunk ${seed} still has mid-session dynamic chunk imports: ${seedDynamics.join(', ')}`)
    process.exit(1)
  }
}
const mcpStaticChunks = new Set()
const mcpQueue = [...mcpSeedChunks]
while (mcpQueue.length > 0) {
  const current = mcpQueue.shift()
  if (mcpStaticChunks.has(current))
    continue
  mcpStaticChunks.add(current)
  for (const dep of staticChunkDeps.get(current) ?? []) {
    mcpQueue.push(dep.replace(/^\.\//, ''))
  }
}
const mcpForbiddenDynamicMarkers = [
  'probeInternal',
  'fetchChannelCompatibilityContext',
  'fetchBundleVersionRow',
  'runPrescanGate',
  'findSignableTargets',
  'sendCliEvent',
]
for (const chunkName of mcpStaticChunks) {
  for (const dep of dynamicChunkDeps.get(chunkName) ?? []) {
    const targetName = dep.replace(/^\.\//, '')
    const targetFile = cliDistJsFiles.find(file => file.name === targetName)
    if (!targetFile)
      continue
    const matched = mcpForbiddenDynamicMarkers.filter(marker => targetFile.content.includes(marker))
    if (matched.length > 0) {
      console.error(`❌ MCP-reachable chunk ${chunkName} dynamically imports ${targetName} (${matched.join(', ')})`)
      process.exit(1)
    }
  }
}
console.log(`✅ MCP entry chunks (${mcpSeedChunks.join(', ')}) and ${mcpStaticChunks.size} static chunks have no mid-session dynamic MCP tool imports`)

console.log('\n✅ All bundle integrity tests passed!')
console.log('\n📊 Summary:')
console.log(`   - semver package: excluded ✓`)
console.log(`   - @std/semver: included ✓`)
console.log(`   - @capacitor/cli: included ✓`)
console.log(`   - Hardcoded paths: none ✓`)
console.log(`   - Runtime resolution: enabled ✓`)
console.log(`   - Split chunk imports (${relativeImportCount}): all valid ✓`)
console.log(`   - SDK & workers (${workerEntries.length}): loaded cleanly ✓`)
console.log(`   - MCP entry chunks: eager tool loading ✓`)
console.log(`   - Bundle size: ${((cliSize + sdkSize) / 1024).toFixed(0)} KB`)
