#!/usr/bin/env node

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { chdir, cwd } from 'node:process'
import { calculateNativeFingerprint } from '../src/native-fingerprint.ts'
import { checkCompatibilityCloud, getAllPackagesDependencies, getCompatibilityDetails, getLocalDependencies } from '../src/utils.ts'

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

// Regression tests for review findings:
// 1. Leftover/empty local node_modules/<plugin> shadowing a hoisted native plugin
// 2. Nested node_modules containing native files (root & non-root)
// 3. Symlinked ios / android platform directories (checksums, same-version change detection, broken/cyclic links)
const regressionDir = join(tmpdir(), `capgo-native-dependencies-regressions-${process.pid}`)
const regAppDir = join(regressionDir, 'packages', 'app')
const regRootNm = join(regressionDir, 'node_modules')
const regAppNm = join(regAppDir, 'node_modules')

try {
  mkdirSync(regAppNm, { recursive: true })
  mkdirSync(regRootNm, { recursive: true })

  // 1a. Leftover app/node_modules/leftover-gradle-plugin with only android/build/tmp.txt
  //     shadowing a real hoisted native plugin in root node_modules
  writeFiles(join(regAppNm, 'leftover-gradle-plugin'), {
    'android/build/tmp.txt': 'stale gradle artifact\n',
  })
  const hoistedGradlePluginDir = join(regRootNm, 'leftover-gradle-plugin')
  mkdirSync(hoistedGradlePluginDir, { recursive: true })
  writeJson(join(hoistedGradlePluginDir, 'package.json'), {
    name: 'leftover-gradle-plugin',
    version: '1.0.0',
    capacitor: { ios: { src: 'ios' }, android: { src: 'android' } },
  })
  writeFiles(hoistedGradlePluginDir, {
    'ios/Sources/LeftoverPlugin.swift': 'final class LeftoverPlugin {}\n',
    'android/build.gradle': 'dependencies { implementation "androidx.core:core:1.12.0" }\n',
    'android/src/main/java/LeftoverPlugin.java': 'public class LeftoverPlugin {}\n',
  })

  // 1b. Leftover app/node_modules/leftover-nm-plugin with only nested node_modules/
  //     shadowing a real hoisted native plugin in root node_modules
  writeFiles(join(regAppNm, 'leftover-nm-plugin'), {
    'node_modules/sub/index.js': 'export {}\n',
  })
  const hoistedNmPluginDir = join(regRootNm, 'leftover-nm-plugin')
  mkdirSync(hoistedNmPluginDir, { recursive: true })
  writeJson(join(hoistedNmPluginDir, 'package.json'), {
    name: 'leftover-nm-plugin',
    version: '2.1.0',
    capacitor: { ios: { src: 'ios' } },
  })
  writeFiles(hoistedNmPluginDir, {
    'ios/Sources/HoistedPlugin.swift': 'final class HoistedPlugin {}\n',
  })

  // 2a. Non-native parent declaring capacitor.ios/android with native files only in root node_modules/
  const nestedRootNmPluginDir = join(regRootNm, 'nested-root-nm-only')
  mkdirSync(nestedRootNmPluginDir, { recursive: true })
  writeJson(join(nestedRootNmPluginDir, 'package.json'), {
    name: 'nested-root-nm-only',
    version: '1.0.0',
    capacitor: { ios: { src: 'ios' }, android: { src: 'android' } },
  })
  writeFiles(nestedRootNmPluginDir, {
    'dist/index.js': 'export {}\n',
    'node_modules/child-native/ios/Child.swift': 'final class Child {}\n',
  })

  // 2b. Non-native parent declaring capacitor.ios/android with native files only in example/node_modules/
  const nestedExampleNmPluginDir = join(regRootNm, 'nested-example-nm-only')
  mkdirSync(nestedExampleNmPluginDir, { recursive: true })
  writeJson(join(nestedExampleNmPluginDir, 'package.json'), {
    name: 'nested-example-nm-only',
    version: '1.0.0',
    capacitor: { ios: { src: 'ios' }, android: { src: 'android' } },
  })
  writeFiles(nestedExampleNmPluginDir, {
    'dist/index.js': 'export {}\n',
    'example/node_modules/child-native/ios/Child.swift': 'final class Child {}\n',
  })

  // 2c. Real native plugin that ALSO contains a vendored non-root node_modules (ios/node_modules/)
  //     must stay native AND keep non-root node_modules files in fingerprint & checksum parity
  const vendoredNativePluginDir = join(regRootNm, 'vendored-nested-nm-native')
  mkdirSync(vendoredNativePluginDir, { recursive: true })
  writeJson(join(vendoredNativePluginDir, 'package.json'), {
    name: 'vendored-nested-nm-native',
    version: '1.2.0',
    capacitor: { ios: { src: 'ios' } },
  })
  writeFiles(vendoredNativePluginDir, {
    'ios/Sources/OwnPlugin.swift': 'final class OwnPlugin {}\n',
    'ios/node_modules/vendor/Vendor.swift': 'final class Vendor {}\n',
  })

  // 3a. Plugin with symlinked ios/ directory + real android/ directory
  const sharedIosDir = join(regressionDir, 'shared-ios')
  writeFiles(sharedIosDir, {
    'Package.swift': '// swift-tools-version:5.9\nlet shared = 1\n',
    'Sources/LinkedIosPlugin.swift': 'final class LinkedIosPlugin { let v = 1 }\n',
  })
  const symlinkIosPluginDir = join(regRootNm, 'symlink-ios-plugin')
  mkdirSync(symlinkIosPluginDir, { recursive: true })
  writeJson(join(symlinkIosPluginDir, 'package.json'), {
    name: 'symlink-ios-plugin',
    version: '3.0.0',
    capacitor: { ios: { src: 'ios' }, android: { src: 'android' } },
  })
  symlinkSync(sharedIosDir, join(symlinkIosPluginDir, 'ios'), 'dir')
  writeFiles(symlinkIosPluginDir, {
    'LinkedIos.podspec': 's.version = package[\'version\']\n',
    'android/build.gradle': 'dependencies { implementation "androidx.core:core:1.12.0" }\n',
    'android/src/main/java/LinkedAndroid.java': 'public class LinkedAndroid {}\n',
  })

  // 3b. Plugin with real ios/ directory + symlinked android/ directory
  const sharedAndroidDir = join(regressionDir, 'shared-android')
  writeFiles(sharedAndroidDir, {
    'build.gradle': 'dependencies { implementation "androidx.core:core:1.13.0" }\n',
    'build.gradle.kts': 'dependencies { implementation("androidx.core:core:1.13.0") }\n',
    'src/main/kotlin/LinkedAndroidPlugin.kt': 'class LinkedAndroidPlugin\n',
  })
  const symlinkAndroidPluginDir = join(regRootNm, 'symlink-android-plugin')
  mkdirSync(symlinkAndroidPluginDir, { recursive: true })
  writeJson(join(symlinkAndroidPluginDir, 'package.json'), {
    name: 'symlink-android-plugin',
    version: '3.1.0',
    capacitor: { ios: { src: 'ios' }, android: { src: 'android' } },
  })
  writeFiles(symlinkAndroidPluginDir, {
    'ios/Sources/RealIosPlugin.swift': 'final class RealIosPlugin {}\n',
  })
  symlinkSync(sharedAndroidDir, join(symlinkAndroidPluginDir, 'android'), 'dir')

  // 3c. Plugin with broken symlinked ios/ + self-cyclic symlinked android/ (must not crash or hang)
  const cyclicSymlinkPluginDir = join(regRootNm, 'cyclic-symlink-plugin')
  mkdirSync(cyclicSymlinkPluginDir, { recursive: true })
  writeJson(join(cyclicSymlinkPluginDir, 'package.json'), {
    name: 'cyclic-symlink-plugin',
    version: '1.0.0',
    capacitor: { ios: { src: 'ios' }, android: { src: 'android' } },
  })
  writeFiles(cyclicSymlinkPluginDir, {
    'RootNative.swift': 'final class RootNative {}\n',
  })
  symlinkSync(join(regressionDir, 'does-not-exist'), join(cyclicSymlinkPluginDir, 'ios'), 'dir')
  symlinkSync(cyclicSymlinkPluginDir, join(cyclicSymlinkPluginDir, 'android'), 'dir')

  // 4a. Versionless private linked native plugin (no version field in package.json) must stay native
  const versionlessNativePluginDir = join(regRootNm, 'versionless-private-plugin')
  mkdirSync(versionlessNativePluginDir, { recursive: true })
  writeJson(join(versionlessNativePluginDir, 'package.json'), {
    name: 'versionless-private-plugin',
    capacitor: { ios: { src: 'ios' } },
  })
  writeFiles(versionlessNativePluginDir, {
    'ios/Sources/PrivatePlugin.swift': 'final class PrivatePlugin {}\n',
  })

  // 4b. Stub local package.json ({}) must not hide a complete hoisted native plugin
  const stubLocalDir = join(regAppNm, 'stub-local-plugin')
  mkdirSync(stubLocalDir, { recursive: true })
  writeJson(join(stubLocalDir, 'package.json'), {})
  const hoistedStubPluginDir = join(regRootNm, 'stub-local-plugin')
  mkdirSync(hoistedStubPluginDir, { recursive: true })
  writeJson(join(hoistedStubPluginDir, 'package.json'), {
    name: 'stub-local-plugin',
    version: '1.4.0',
    capacitor: { ios: { src: 'ios' } },
  })
  writeFiles(hoistedStubPluginDir, {
    'ios/Sources/StubHoistedPlugin.swift': 'final class StubHoistedPlugin {}\n',
  })

  // 4c. Mixed-case platform folder (iOS/) preserves checksum parity with main on case-insensitive FS
  const mixedCaseIosPluginDir = join(regRootNm, 'mixed-case-ios-plugin')
  mkdirSync(mixedCaseIosPluginDir, { recursive: true })
  writeJson(join(mixedCaseIosPluginDir, 'package.json'), {
    name: 'mixed-case-ios-plugin',
    version: '1.0.0',
    capacitor: { ios: { src: 'iOS' } },
  })
  writeFiles(mixedCaseIosPluginDir, {
    'iOS/Sources/MixedCasePlugin.swift': 'final class MixedCasePlugin {}\n',
  })

  const regPkgPath = join(regAppDir, 'package.json')
  writeJson(regPkgPath, {
    name: 'regression-app',
    dependencies: {
      'leftover-gradle-plugin': '^1.0.0',
      'leftover-nm-plugin': '^2.0.0',
      'nested-root-nm-only': '^1.0.0',
      'nested-example-nm-only': '^1.0.0',
      'vendored-nested-nm-native': '^1.0.0',
      'symlink-ios-plugin': '^3.0.0',
      'symlink-android-plugin': '^3.0.0',
      'cyclic-symlink-plugin': '^1.0.0',
      'versionless-private-plugin': 'file:../private-plugin',
      'stub-local-plugin': '^1.4.0',
      'mixed-case-ios-plugin': '^1.0.0',
    },
  })

  const regDeps = await getLocalDependencies(regPkgPath, undefined)
  const regByName = new Map(regDeps.map(dep => [dep.name, dep]))

  // 1. Leftover folders must not hide hoisted native plugins
  for (const [pkgName, pkgDir, expectedVersion] of [
    ['leftover-gradle-plugin', hoistedGradlePluginDir, '1.0.0'],
    ['leftover-nm-plugin', hoistedNmPluginDir, '2.1.0'],
  ]) {
    const dep = regByName.get(pkgName)
    const refChecksums = referencePlatformChecksums(pkgDir)
    const refFingerprint = calculateNativeFingerprint(pkgDir)
    assert.equal(dep?.version, expectedVersion, `${pkgName} version`)
    assert.equal(dep?.native, true, `${pkgName} native`)
    assert.equal(dep?.ios_checksum, refChecksums.ios_checksum, `${pkgName} ios_checksum`)
    assert.equal(dep?.android_checksum, refChecksums.android_checksum, `${pkgName} android_checksum`)
    assert.equal(dep?.native_fingerprint, refFingerprint, `${pkgName} native_fingerprint`)
    assert.match(dep?.native_fingerprint ?? '', /^v1:[0-9a-f]{64}$/, `${pkgName} fingerprint format`)
  }

  // Verify checkCompatibilityCloud catches version_mismatch on the hoisted plugin
  const leftoverCompat = await checkCompatibilityCloud(
    'key',
    'com.example.app',
    'prod',
    regPkgPath,
    undefined,
    {},
    [{ name: 'leftover-gradle-plugin', version: '0.5.0', requested_version: '^0.5.0' }],
    regDeps,
  )
  const leftoverMismatch = leftoverCompat.finalCompatibility.find(item => item.name === 'leftover-gradle-plugin')
  assert.ok(leftoverMismatch, 'leftover-gradle-plugin must be included in compatibility check')
  const leftoverDetails = getCompatibilityDetails(leftoverMismatch)
  assert.equal(leftoverDetails.compatible, false)
  assert.ok(leftoverDetails.reasons.includes('version_mismatch'))

  // 2. Nested node_modules native files must NOT make a non-native parent native
  for (const pkgName of ['nested-root-nm-only', 'nested-example-nm-only']) {
    const dep = regByName.get(pkgName)
    assert.equal(dep?.native, false, `${pkgName} must not be native`)
    assert.equal(dep?.ios_checksum, undefined, `${pkgName} ios_checksum`)
    assert.equal(dep?.android_checksum, undefined, `${pkgName} android_checksum`)
    assert.equal(dep?.native_fingerprint, undefined, `${pkgName} native_fingerprint`)
  }

  // Real native plugin with vendored non-root node_modules preserves exact parity
  const vendoredDep = regByName.get('vendored-nested-nm-native')
  const vendoredRefChecksums = referencePlatformChecksums(vendoredNativePluginDir)
  const vendoredRefFingerprint = calculateNativeFingerprint(vendoredNativePluginDir)
  assert.equal(vendoredDep?.native, true)
  assert.equal(vendoredDep?.ios_checksum, vendoredRefChecksums.ios_checksum)
  assert.equal(vendoredDep?.android_checksum, vendoredRefChecksums.android_checksum)
  assert.equal(vendoredDep?.native_fingerprint, vendoredRefFingerprint)

  // 3. Symlinked ios / android directories preserve platform checksum parity with main
  for (const [pkgName, pkgDir] of [
    ['symlink-ios-plugin', symlinkIosPluginDir],
    ['symlink-android-plugin', symlinkAndroidPluginDir],
  ]) {
    const dep = regByName.get(pkgName)
    const refChecksums = referencePlatformChecksums(pkgDir)
    const refFingerprint = calculateNativeFingerprint(pkgDir)
    assert.equal(dep?.native, true, `${pkgName} native`)
    assert.ok(dep?.ios_checksum, `${pkgName} ios_checksum must be populated`)
    assert.ok(dep?.android_checksum, `${pkgName} android_checksum must be populated`)
    assert.equal(dep?.ios_checksum, refChecksums.ios_checksum, `${pkgName} ios_checksum parity`)
    assert.equal(dep?.android_checksum, refChecksums.android_checksum, `${pkgName} android_checksum parity`)
    assert.equal(dep?.native_fingerprint, refFingerprint, `${pkgName} native_fingerprint parity`)
    assert.equal(dep?.native_fingerprint, undefined, `${pkgName} fingerprint falls back to undefined on symlink`)
  }

  // Same-version change inside symlinked ios target must change ios_checksum and trigger incompatibility
  const initialSymlinkIos = regByName.get('symlink-ios-plugin')
  writeFileSync(join(sharedIosDir, 'Sources', 'LinkedIosPlugin.swift'), 'final class LinkedIosPlugin { let v = 2 }\n')
  const updatedRegDeps = await getLocalDependencies(regPkgPath, undefined)
  const updatedSymlinkIos = updatedRegDeps.find(dep => dep.name === 'symlink-ios-plugin')
  assert.notEqual(updatedSymlinkIos?.ios_checksum, initialSymlinkIos?.ios_checksum)
  assert.equal(updatedSymlinkIos?.ios_checksum, referencePlatformChecksums(symlinkIosPluginDir).ios_checksum)

  const symlinkChangeCompat = await checkCompatibilityCloud(
    'key',
    'com.example.app',
    'prod',
    regPkgPath,
    undefined,
    {},
    [{
      name: 'symlink-ios-plugin',
      version: initialSymlinkIos.version,
      requested_version: initialSymlinkIos.requested_version,
      ios_checksum: initialSymlinkIos.ios_checksum,
      android_checksum: initialSymlinkIos.android_checksum,
      native_fingerprint: initialSymlinkIos.native_fingerprint,
    }],
    updatedRegDeps,
  )
  const symlinkMismatch = symlinkChangeCompat.finalCompatibility.find(item => item.name === 'symlink-ios-plugin')
  assert.ok(symlinkMismatch, 'symlink-ios-plugin must be included in compatibility check')
  const symlinkDetails = getCompatibilityDetails(symlinkMismatch)
  assert.equal(symlinkDetails.compatible, false)
  assert.ok(symlinkDetails.reasons.includes('ios_code_changed'))

  // Broken and self-cyclic platform symlinks complete safely without hanging or throwing
  const cyclicDep = regByName.get('cyclic-symlink-plugin')
  assert.equal(cyclicDep?.native, true)
  assert.equal(cyclicDep?.ios_checksum, undefined)
  assert.equal(cyclicDep?.native_fingerprint, undefined)

  // 4. Versionless native plugin, stub local package.json, and mixed-case iOS/ folder parity
  const versionlessDep = regByName.get('versionless-private-plugin')
  const versionlessRefChecksums = referencePlatformChecksums(versionlessNativePluginDir)
  assert.equal(versionlessDep?.native, true)
  assert.equal(versionlessDep?.ios_checksum, versionlessRefChecksums.ios_checksum)
  assert.equal(versionlessDep?.native_fingerprint, calculateNativeFingerprint(versionlessNativePluginDir))

  const stubHoistedDep = regByName.get('stub-local-plugin')
  const stubHoistedRefChecksums = referencePlatformChecksums(hoistedStubPluginDir)
  assert.equal(stubHoistedDep?.version, '1.4.0')
  assert.equal(stubHoistedDep?.native, true)
  assert.equal(stubHoistedDep?.ios_checksum, stubHoistedRefChecksums.ios_checksum)
  assert.equal(stubHoistedDep?.native_fingerprint, calculateNativeFingerprint(hoistedStubPluginDir))

  const mixedCaseDep = regByName.get('mixed-case-ios-plugin')
  const mixedCaseRefChecksums = referencePlatformChecksums(mixedCaseIosPluginDir)
  assert.equal(mixedCaseDep?.native, true)
  assert.equal(mixedCaseDep?.ios_checksum, mixedCaseRefChecksums.ios_checksum)
  assert.equal(mixedCaseDep?.native_fingerprint, calculateNativeFingerprint(mixedCaseIosPluginDir))

  console.log('leftover folders, nested node_modules, and symlinked platform directory regressions verified')
}
finally {
  rmSync(regressionDir, { recursive: true, force: true })
}
