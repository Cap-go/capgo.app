#!/usr/bin/env node

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { chdir, cwd } from 'node:process'
import { calculateNativeFingerprint } from '../src/native-fingerprint.ts'
import { checkCompatibilityCloud, getAllPackagesDependencies, getLocalDependencies } from '../src/utils.ts'

const fixtureDir = join(tmpdir(), `capgo-native-dependencies-${process.pid}`)
const nodeModulesDir = join(fixtureDir, 'node_modules')

function writeJson(path, data) {
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`)
}

function writePackage(name, version, options = {}) {
  const { packageJson = {}, files = {} } = options
  const packageDir = join(nodeModulesDir, ...name.split('/'))
  mkdirSync(packageDir, { recursive: true })
  writeJson(join(packageDir, 'package.json'), { name, version, ...packageJson })

  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = join(packageDir, relativePath)
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, content)
  }
}

try {
  mkdirSync(nodeModulesDir, { recursive: true })
  writeJson(join(fixtureDir, 'package.json'), {
    dependencies: {
      '@capgo/capacitor-updater': '^8.0.0',
      '@capgo/cli': 'workspace:*',
    },
    devDependencies: {},
  })

  writePackage('@capgo/capacitor-updater', '8.3.0', {
    packageJson: {
      capacitor: {
        ios: { src: 'ios' },
      },
    },
    files: {
      'ios/UpdaterPlugin.swift': 'final class UpdaterPlugin {}\n',
    },
  })
  writePackage('@capgo/cli', '8.21.0', {
    files: {
      'src/build/MacSigning.swift': 'final class MacSigning {}\n',
    },
  })

  const dependencies = await getLocalDependencies(join(fixtureDir, 'package.json'), nodeModulesDir)

  const nativeDependencies = dependencies.filter(dep => dep.native)
  const cliDependency = dependencies.find(dep => dep.name === '@capgo/cli')

  assert.equal(cliDependency?.native, false)
  assert.deepEqual(
    nativeDependencies.map(dep => dep.name),
    ['@capgo/capacitor-updater'],
  )
  assert.equal(nativeDependencies[0].version, '8.3.0')
  assert.equal(nativeDependencies[0].requested_version, '^8.0.0')

  console.log('unrelated native-looking packages are excluded from native compatibility metadata')
}
finally {
  rmSync(fixtureDir, { recursive: true, force: true })
}

// Monorepo hoisting: dependencies installed at the workspace root node_modules
// must be discovered when no explicit --node-modules path is given, by walking
// up parent directories from the app package.
const monorepoDir = join(tmpdir(), `capgo-native-dependencies-hoist-${process.pid}`)
const appDir = join(monorepoDir, 'packages', 'app')
const rootNodeModules = join(monorepoDir, 'node_modules')
const originalCwd = cwd()

try {
  mkdirSync(appDir, { recursive: true })
  mkdirSync(rootNodeModules, { recursive: true })

  writeJson(join(appDir, 'package.json'), {
    name: 'app',
    dependencies: {
      '@capgo/capacitor-updater': '^8.0.0',
    },
  })

  // Hoisted to the workspace root, not the app-local node_modules.
  const hoistedPackageDir = join(rootNodeModules, '@capgo', 'capacitor-updater')
  mkdirSync(join(hoistedPackageDir, 'ios'), { recursive: true })
  writeJson(join(hoistedPackageDir, 'package.json'), {
    name: '@capgo/capacitor-updater',
    version: '8.3.0',
    capacitor: { ios: { src: 'ios' } },
  })
  writeFileSync(join(hoistedPackageDir, 'ios', 'UpdaterPlugin.swift'), 'final class UpdaterPlugin {}\n')

  // Run from the app directory so the default node_modules resolution has to
  // walk up to the workspace root.
  chdir(appDir)
  const dependencies = await getLocalDependencies(join(appDir, 'package.json'), undefined)
  const updater = dependencies.find(dep => dep.name === '@capgo/capacitor-updater')

  assert.equal(updater?.version, '8.3.0')
  assert.equal(updater?.native, true)

  console.log('hoisted monorepo dependencies are resolved via the parent-directory walk')
}
finally {
  chdir(originalCwd)
  rmSync(monorepoDir, { recursive: true, force: true })
}

// Reference platform checksum implementation matching origin/main for bit-for-bit parity checks.
const referenceNativeFileRegex = /([A-Za-z0-9]+)\.(java|swift|kt|scala)$/

function referenceReadFullPaths(dir) {
  if (!existsSync(dir))
    return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(dir, entry.name)
    return entry.isDirectory() ? referenceReadFullPaths(fullPath) : [fullPath]
  })
}

function referencePlatformChecksums(dependencyFolderPath) {
  const compute = (platform) => {
    const platformDir = join(dependencyFolderPath, platform)
    const nativeFiles = existsSync(platformDir)
      ? referenceReadFullPaths(platformDir).filter(file => referenceNativeFileRegex.test(file))
      : []
    const configFiles = []
    if (platform === 'ios') {
      for (const entry of readdirSync(dependencyFolderPath)) {
        if (entry.endsWith('.podspec'))
          configFiles.push(join(dependencyFolderPath, entry))
      }
      if (existsSync(join(dependencyFolderPath, 'Package.swift')))
        configFiles.push(join(dependencyFolderPath, 'Package.swift'))
      if (existsSync(join(dependencyFolderPath, 'ios', 'Package.swift')))
        configFiles.push(join(dependencyFolderPath, 'ios', 'Package.swift'))
    }
    else {
      const gradle = join(dependencyFolderPath, 'android', 'build.gradle')
      const gradleKts = join(dependencyFolderPath, 'android', 'build.gradle.kts')
      if (existsSync(gradle))
        configFiles.push(gradle)
      if (existsSync(gradleKts))
        configFiles.push(gradleKts)
    }
    const allFiles = [...nativeFiles, ...configFiles].sort((a, b) => a.localeCompare(b))
    if (allFiles.length === 0)
      return undefined
    const hash = createHash('sha256')
    for (const file of allFiles) {
      hash.update(relative(dependencyFolderPath, file))
      hash.update(readFileSync(file))
    }
    return hash.digest('hex')
  }
  return { ios_checksum: compute('ios'), android_checksum: compute('android') }
}

// Parity: ESM exports-restricted packages, pnpm symlinks, broken symlinks,
// missing package.json, local shadow stopping at first resolved node_modules,
// and bit-for-bit native_fingerprint & platform checksums across plugin shapes.
const parityDir = join(tmpdir(), `capgo-native-dependencies-parity-${process.pid}`)
const parityAppDir = join(parityDir, 'packages', 'mobile')
const parityRootNm = join(parityDir, 'node_modules')
const parityAppNm = join(parityAppDir, 'node_modules')

function writeFiles(baseDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = join(baseDir, rel)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
}

try {
  mkdirSync(parityAppNm, { recursive: true })
  mkdirSync(parityRootNm, { recursive: true })

  // 1. Plugin with root Package.swift, ios/Package.swift, podspec, build.gradle, nested Swift/Java/Kotlin
  const fullPluginDir = join(parityRootNm, '@capgo', 'full-plugin')
  mkdirSync(fullPluginDir, { recursive: true })
  writeJson(join(fullPluginDir, 'package.json'), {
    name: '@capgo/full-plugin',
    version: '4.2.1',
    type: 'module',
    exports: { '.': './dist/index.js' },
    capacitor: { ios: { src: 'ios' }, android: { src: 'android' } },
  })
  writeFiles(fullPluginDir, {
    'FullPlugin.podspec': 'Pod::Spec.new do |s|\n  s.version = package[\'version\']\n  s.source_files = \'ios/Sources/**/*.swift\'\nend\n',
    'Package.swift': '// swift-tools-version:5.9\n',
    'ios/Package.swift': '// swift-tools-version:5.9\nlet iosOnly = true\n',
    'ios/Sources/Core/Plugin.swift': 'final class Plugin {}\n',
    'ios/Sources/Extra/Helper.swift': 'final class Helper {}\n',
    'android/build.gradle': 'dependencies { implementation "androidx.core:core:1.12.0" }\n',
    'android/src/main/java/com/example/Plugin.java': 'public class Plugin {}\n',
    'android/src/main/kotlin/com/example/Helper.kt': 'class Helper\n',
    'android/src/main/AndroidManifest.xml': '<manifest />\n',
    'dist/index.js': 'export {}\n',
    'README.md': '# docs\n',
  })

  // 2. pnpm-style symlinked plugin with build.gradle.kts and ESM exports restriction
  const pnpmTargetDir = join(parityRootNm, '.pnpm', '@capgo+pnpm-plugin@2.5.0', 'node_modules', '@capgo', 'pnpm-plugin')
  mkdirSync(pnpmTargetDir, { recursive: true })
  writeJson(join(pnpmTargetDir, 'package.json'), {
    name: '@capgo/pnpm-plugin',
    version: '2.5.0',
    type: 'module',
    exports: { '.': './dist/index.js' },
    capacitor: { ios: { src: 'ios' }, android: { src: 'android' } },
  })
  writeFiles(pnpmTargetDir, {
    'PnpmPlugin.podspec': 's.version = package[\'version\']\n',
    'ios/Sources/PnpmPlugin.swift': 'final class PnpmPlugin {}\n',
    'android/build.gradle.kts': 'dependencies { implementation("androidx.core:core:1.13.0") }\n',
    'android/src/main/kotlin/PnpmPlugin.kt': 'class PnpmPlugin\n',
    'dist/index.js': 'export {}\n',
  })
  mkdirSync(join(parityAppNm, '@capgo'), { recursive: true })
  symlinkSync(pnpmTargetDir, join(parityAppNm, '@capgo', 'pnpm-plugin'), 'dir')

  // 3. Cordova plugin.xml plugin (native: true, fingerprint: undefined)
  const cordovaPluginDir = join(parityRootNm, 'cordova-plugin-sample')
  mkdirSync(cordovaPluginDir, { recursive: true })
  writeJson(join(cordovaPluginDir, 'package.json'), { name: 'cordova-plugin-sample', version: '1.3.0' })
  writeFiles(cordovaPluginDir, {
    'plugin.xml': '<plugin id="cordova-plugin-sample" />\n',
    'src/ios/Sample.swift': 'class Sample {}\n',
  })

  // 4. Non-native app-local package shadowing a hoisted version (must stop at local via break)
  mkdirSync(join(parityRootNm, 'shadowed-lib'), { recursive: true })
  writeJson(join(parityRootNm, 'shadowed-lib', 'package.json'), {
    name: 'shadowed-lib',
    version: '1.0.0',
    exports: { '.': './index.js' },
  })
  mkdirSync(join(parityAppNm, 'shadowed-lib'), { recursive: true })
  writeJson(join(parityAppNm, 'shadowed-lib', 'package.json'), {
    name: 'shadowed-lib',
    version: '2.0.0',
    exports: { '.': './index.js' },
  })

  // 5. Missing package.json inside installed dir + broken symlink (for getAllPackagesDependencies)
  mkdirSync(join(parityRootNm, 'no-pkg-json'), { recursive: true })
  writeFileSync(join(parityRootNm, 'no-pkg-json', 'index.js'), 'export {}\n')
  symlinkSync(join(parityDir, 'missing-target'), join(parityRootNm, 'broken-symlink'), 'dir')

  const parityPkgPath = join(parityAppDir, 'package.json')
  writeJson(parityPkgPath, {
    name: 'parity-app',
    dependencies: {
      '@capgo/full-plugin': '^4.0.0',
      '@capgo/pnpm-plugin': '^2.0.0',
      'cordova-plugin-sample': '^1.0.0',
      'shadowed-lib': '^2.0.0',
      'no-pkg-json': '^0.9.1',
    },
  })

  // Verify getAllPackagesDependencies across ESM exports-restricted, symlinked, hoisted, shadowed, and missing package.json
  const allDeps = await getAllPackagesDependencies(parityAppDir, parityPkgPath)
  assert.equal(allDeps.get('@capgo/full-plugin'), '4.2.1')
  assert.equal(allDeps.get('@capgo/pnpm-plugin'), '2.5.0')
  assert.equal(allDeps.get('cordova-plugin-sample'), '1.3.0')
  assert.equal(allDeps.get('shadowed-lib'), '2.0.0')
  assert.equal(allDeps.get('no-pkg-json'), '0.9.1')

  // Broken symlink gracefully falls back to declared version in getAllPackagesDependencies
  const brokenPkgPath = join(parityAppDir, 'broken.package.json')
  writeJson(brokenPkgPath, {
    name: 'broken-app',
    dependencies: { 'broken-symlink': '^3.1.4' },
  })
  const brokenDeps = await getAllPackagesDependencies(parityAppDir, brokenPkgPath)
  assert.equal(brokenDeps.get('broken-symlink'), '3.1.4')

  // Verify getLocalDependencies bit-for-bit parity against standalone reference functions
  const localDeps = await getLocalDependencies(parityPkgPath, undefined)
  const byName = new Map(localDeps.map(dep => [dep.name, dep]))

  assert.equal(byName.get('shadowed-lib')?.version, '2.0.0')
  assert.equal(byName.get('shadowed-lib')?.native, false)
  assert.equal(byName.get('no-pkg-json')?.version, '0.9.1')
  assert.equal(byName.get('no-pkg-json')?.native, false)

  for (const [pkgName, pkgDir] of [
    ['@capgo/full-plugin', fullPluginDir],
    ['@capgo/pnpm-plugin', join(parityAppNm, '@capgo', 'pnpm-plugin')],
    ['cordova-plugin-sample', cordovaPluginDir],
  ]) {
    const dep = byName.get(pkgName)
    const refChecksums = referencePlatformChecksums(pkgDir)
    const refFingerprint = calculateNativeFingerprint(pkgDir)
    assert.equal(dep?.native, true, `${pkgName} native`)
    assert.equal(dep?.ios_checksum, refChecksums.ios_checksum, `${pkgName} ios_checksum`)
    assert.equal(dep?.android_checksum, refChecksums.android_checksum, `${pkgName} android_checksum`)
    assert.equal(dep?.native_fingerprint, refFingerprint, `${pkgName} native_fingerprint`)
  }
  assert.match(byName.get('@capgo/full-plugin').native_fingerprint, /^v1:[0-9a-f]{64}$/)
  assert.match(byName.get('@capgo/pnpm-plugin').native_fingerprint, /^v1:[0-9a-f]{64}$/)
  assert.equal(byName.get('cordova-plugin-sample').native_fingerprint, undefined)

  // Verify checkCompatibilityCloud with preloadedLocalDependencies matches fresh computation
  const remoteNative = localDeps.filter(dep => dep.native).map(dep => ({
    name: dep.name,
    version: dep.version,
    requested_version: dep.requested_version,
    ios_checksum: dep.ios_checksum,
    android_checksum: dep.android_checksum,
    native_fingerprint: dep.native_fingerprint,
  }))
  const compatFresh = await checkCompatibilityCloud('key', 'com.example.app', 'prod', parityPkgPath, undefined, {}, remoteNative)
  const compatPreloaded = await checkCompatibilityCloud('key', 'com.example.app', 'prod', parityPkgPath, undefined, {}, remoteNative, localDeps)
  assert.deepEqual(compatPreloaded.finalCompatibility, compatFresh.finalCompatibility)
  assert.equal(compatPreloaded.localDependencies, localDeps)

  console.log('ESM exports, pnpm symlinks, shadowed deps, and native_fingerprint/checksum parity verified')
}
finally {
  rmSync(parityDir, { recursive: true, force: true })
}
