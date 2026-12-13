#!/usr/bin/env node

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isBuildNeeded } from '../src/build/needed.ts'
import { buildNativePackagesPayload } from '../src/bundle/upload-artifact.ts'
import { calculateNativeFingerprint } from '../src/native-fingerprint.ts'
import { getCompatibilityDetails } from '../src/utils.ts'

const root = mkdtempSync(join(tmpdir(), 'capgo-native-fingerprint-'))
let count = 0

const basePackage = {
  name: 'plugin',
  version: '1.0.0',
  capacitor: { ios: { src: 'ios' }, android: { src: 'android' } },
  scripts: { build: 'tsc' },
}
const baseFiles = {
  'ios/Sources/Plugin.swift': 'class Plugin {}',
  'android/build.gradle': 'implementation "androidx.core:core:1.0.0"',
  'android/src/main/AndroidManifest.xml': '<manifest />',
  'android/libs/sdk.aar': 'binary',
  'Plugin.podspec': 's.version = package[\'version\']\ns.dependency \'Capacitor\'',
  'dist/index.js': 'export {}',
  'README.md': 'docs',
}

function fingerprint({ packageJson = {}, files = {} } = {}) {
  const dir = join(root, String(count++))
  const all = { ...baseFiles, 'package.json': JSON.stringify({ ...basePackage, ...packageJson }), ...files }
  for (const [file, content] of Object.entries(all)) {
    if (content === undefined)
      continue
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), content)
  }
  return calculateNativeFingerprint(dir)
}

try {
  const base = fingerprint()
  assert.match(base, /^v1:[0-9a-f]{64}$/)

  // A release without native changes keeps the fingerprint.
  assert.equal(fingerprint({
    packageJson: { version: '1.1.0', scripts: { build: 'vite build' }, devDependencies: { typescript: '7.0.0' } },
    files: {
      'README.md': 'new docs',
      'dist/index.js': 'export const a = 1',
      'src/index.ts': 'export const a = 1',
      'node_modules/dep/ios/A.swift': 'x',
      '.DS_Store': 'x',
    },
  }), base)

  // Anything that can reach the store binary changes it, including what the checksums miss.
  for (const [label, change] of Object.entries({
    'swift': { files: { 'ios/Sources/Plugin.swift': 'class Plugin { let a = 1 }' } },
    'objective-c': { files: { 'ios/Sources/Plugin.m': '@implementation' } },
    'c++ next to web code': { files: { 'src/core.cpp': 'int main() {}' } },
    'manifest': { files: { 'android/src/main/AndroidManifest.xml': '<manifest package="a" />' } },
    'bundled binary': { files: { 'android/libs/sdk.aar': 'binary 2' } },
    'gradle dependency': { files: { 'android/build.gradle': 'implementation "androidx.core:core:2.0.0"' } },
    'removed file': { files: { 'android/libs/sdk.aar': undefined } },
    'renamed file': { files: { 'android/libs/sdk.aar': undefined, 'android/libs/sdk2.aar': 'binary' } },
    'peer dependency': { packageJson: { peerDependencies: { '@capacitor/core': '^9.0.0' } } },
    'vendored package': { files: { 'ios/node_modules/x/A.swift': 'class A {}' } },
    'root notice': { files: { 'NOTICE.md': 'notice' } },
    'root dotfile': { files: { '.config': 'a=1' } },
    'doc used as an app resource': { files: { 'ios/Resources/terms.md': 'terms' } },
    'dotfile used as an app resource': { files: { 'android/src/main/assets/.config': 'a=1' } },
    'empty file': { files: { 'android/src/main/assets/flag': '' } },
  }))
    assert.notEqual(fingerprint(change), base, label)

  // The version counts when native code is built from it.
  for (const files of [
    { 'Plugin.podspec': 's.dependency \'SDK\', package[\'version\']' },
    { 'Plugin.podspec': 's.version = package[\'version\']\ns.pod_target_xcconfig = { \'DEF\' => package[\'version\'] }' },
    { 'Plugin.podspec': 's.version = package[\'version\']; s.dependency \'SDK\', package[\'version\']' },
    { 'android/build.gradle': 'def v = new JsonSlurper().parse(file("../package.json")).version' },
  ])
    assert.notEqual(fingerprint({ files }), fingerprint({ files, packageJson: { version: '1.1.0' } }))

  // It does not when it only describes the pod.
  const describedPod = { 'Plugin.podspec': 's.version = package[\'version\'];\ns.dependency \'SDK\'' }
  assert.equal(fingerprint({ files: describedPod }), fingerprint({ files: describedPod, packageJson: { version: '1.1.0' } }))

  // No fingerprint when native and web files cannot be told apart.
  assert.equal(fingerprint({ files: { 'plugin.xml': '<plugin />' } }), undefined)
  for (const src of ['src/ios', './dist', '.', './', '../shared', 'ios/../dist', 'ios/..'])
    assert.equal(fingerprint({ packageJson: { capacitor: { ios: { src } } } }), undefined, src)
  assert.equal(fingerprint({ packageJson: { scripts: { 'capacitor:sync:after': 'node dist/patch.js' } } }), undefined)
  for (const [file, content] of [
    ['Plugin.podspec', 's.resources = [\'dist/config.json\']'],
    ['Plugin.podspec', 's.resources = %w[dist/a.json]'],
    ['Plugin.podspec', 's.resources = \'src/main/config.json\''],
    ['Plugin.podspec', 's.resources = File.join(__dir__, \'dist\', \'a.json\')'],
    ['Plugin.podspec', 's.resources = \'{src,dist}/*.json\''],
    ['Package.swift', 'resources: [.process("dist")]'],
    ['Plugin.podspec', 's.resources = \'README.md\''],
    ['Plugin.podspec', 's.resources = \'*.{md,txt}\''],
    ['Plugin.podspec', 's.resources = \'**/*\''],
    ['Plugin.podspec', 's.resources = \'**/*.json\''],
    ['Plugin.podspec', 's.resources = \'CHANGE*\''],
    ['Plugin.podspec', 's.resources = \'[A-Z]*\''],
    ['Plugin.podspec', 's.resources = %w[ios/a.json *]'],
    ['android/build.gradle', 'assets.srcDirs += [\'..\']'],
    ['Plugin.podspec', 's.vendored_frameworks = \'node_modules/vendor/SDK.xcframework\''],
    ['android/build.gradle', 'commandLine "npm", "run", "generate-native"'],
    ['android/build.gradle', '"node ../generate.js".execute()'],
    ['android/build.gradle', 'tasks.register("generate", Exec) { executable "sh" }'],
    ['android/CMakeLists.txt', 'execute_process(COMMAND python3 generate.py)'],
    ['Plugin.podspec', 's.script_phase = { :script => \'./generate\' }'],
    ['Plugin.podspec', 'system("./generate")'],
    ['Plugin.podspec', 's.prepare_command = \'./generate\''],
    ['Package.swift', 'plugins: [.plugin(name: "Generate")]'],
    ['ios/Package.swift', 'resources: [.process("../dist")]'],
    ['Package@swift-5.9.swift', 'resources: [.process("dist")]'],
    ['Plugin.podspec.json', '{ "resources": "dist/a.json" }'],
    ['android/build.gradle', 'assets.srcDirs = ["../dist"]'],
    ['android/build.gradle', 'assets.srcDirs = ["../src/main"]'],
    ['android/build.gradle', 'new File(projectDir.parentFile, "dist")'],
    ['android/build.gradle', 'sourceSets.main.java.srcDirs += "../../shared"'],
    ['android/build.gradle', 'srcDirs += file("../..")'],
    ['android/build.gradle', 'srcDirs += "$projectDir/../.."'],
    ['android/build.gradle', 'srcDirs += rootDir.parentFile.parentFile'],
    ['android/build.gradle', 'srcDirs += "../../scripts/android/publish-shared"'],
    ['android/build.gradle', 'srcDirs += "../../scripts/android/publish-root.gradle"'],
    ['android/build.gradle', 'srcDirs += "../../scripts/android/publish-root.gradle/../java"'],
    ['android/build.gradle', 'srcDirs += "../../node_modules/@capacitor/../vendor"'],
    ['android/Android.mk', 'LOCAL_SRC_FILES := ../dist/a.c'],
    ['ios/Plugin.xcodeproj/project.pbxproj', 'path = ../dist/a.json;'],
  ])
    assert.equal(fingerprint({ files: { [file]: content } }), undefined, `${file}: ${content}`)
  assert.notEqual(fingerprint({ files: { 'android/build.gradle': 'manifest.srcFile "src/main/AndroidManifest.xml"' } }), undefined)

  assert.notEqual(fingerprint({ files: { 'android/build.gradle': 'implementation fileTree(dir: "libs", include: ["*.jar"])' } }), undefined)
  assert.notEqual(fingerprint({ files: { 'Plugin.podspec': 's.source = { :tag => package[\'name\'] + \'@\' + package[\'version\'] }\ns.source_files = \'ios/Sources/**/*.{swift,h}\'' } }), undefined)
  assert.notEqual(fingerprint({ files: { 'android/settings.gradle': 'new File("../node_modules/@capacitor/android/capacitor")' } }), undefined)
  assert.notEqual(fingerprint({ files: { 'android/build.gradle': 'apply from: file("../../scripts/android/publish-root.gradle")\nsrcDir "../ios/Fixtures"' } }), undefined)
  assert.notEqual(fingerprint({ files: { 'Package.swift': '.package(url: "https://example.com/sdk.git", "2.2.3"..<"2.3.0")' } }), undefined)
  assert.notEqual(fingerprint({ files: { 'android/gradle.properties': '# Android operating system, packaged with your app' } }), undefined)

  // A data file without spaces must not slow the CLI down.
  const start = performance.now()
  assert.notEqual(fingerprint({ files: { 'ios/Resources/data.txt': 'a'.repeat(5 * 1024 * 1024) } }), undefined)
  assert.equal(fingerprint({ files: { 'ios/Resources/data.txt': `${'a/'.repeat(1024 * 1024)}../../../x` } }), undefined)
  assert.ok(performance.now() - start < 5000, 'fingerprint is too slow on a long line')

  // Read in chunks: a change past the first one counts.
  const large = Buffer.alloc(3 * 1024 * 1024)
  const largeChanged = Buffer.from(large)
  largeChanged[large.length - 1] = 1
  assert.notEqual(fingerprint({ files: { 'android/libs/sdk.aar': large } }), fingerprint({ files: { 'android/libs/sdk.aar': largeChanged } }))

  assert.equal(calculateNativeFingerprint(join(root, 'missing')), undefined)

  const versions = { name: 'plugin', localVersion: '1.1.0', remoteVersion: '1.0.0' }
  const same = { ...versions, localNativeFingerprint: base, remoteNativeFingerprint: base }
  assert.equal(isBuildNeeded([same]), false)
  assert.match(getCompatibilityDetails(same).message, /1\.0\.0 → 1\.1\.0, same native code/)
  assert.equal(isBuildNeeded([{ ...same, remoteNativeFingerprint: 'v1:other' }]), true)
  assert.equal(isBuildNeeded([{ ...same, localNativeFingerprint: 'x', remoteNativeFingerprint: 'x' }]), true)
  // Bundles uploaded by an older CLI have no fingerprint: compare versions as before.
  assert.equal(isBuildNeeded([{ ...same, remoteNativeFingerprint: undefined }]), true)
  assert.equal(isBuildNeeded([versions]), true)
  assert.equal(isBuildNeeded([{ ...same, remoteVersion: undefined, remoteNativeFingerprint: undefined }]), true)

  assert.deepEqual(buildNativePackagesPayload([{ name: 'plugin', version: '1.0.0', native: true, native_fingerprint: base }]), [
    { name: 'plugin', version: '1.0.0', requested_version: undefined, native_fingerprint: base },
  ])

  console.log('✅ native fingerprint tests passed')
}
finally {
  rmSync(root, { recursive: true, force: true })
}
