#!/usr/bin/env node
import { spyOn } from 'bun:test'
import * as fs from 'node:fs'
import { lstatSync, mkdtempSync, mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, posix } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import AdmZip from 'adm-zip'

import { shouldIncludeFile, zipDirectory } from '../src/build/request.ts'

async function t(name, fn) {
  try {
    await fn()
    process.stdout.write(`✅ ${name}\n`)
  }
  catch (error) {
    process.stderr.write(`❌ ${error instanceof Error ? error.message : String(error)}\n`)
    throw error
  }
}

function writeFile(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf-8')
}

function assertCapacitorSettingsGradleResolves(zip, settingsEntry = 'android/capacitor.settings.gradle') {
  const content = zip.readAsText(settingsEntry)
  const settingsDirParts = settingsEntry.split('/').slice(0, -1)
  const zipPaths = zip.getEntries().map(entry => entry.entryName)
  for (const match of content.matchAll(/new\s+File\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const rel = match[1].replace(/\\/g, '/')
    if (!rel.includes('node_modules'))
      continue
    const resolvedDir = posix.normalize(posix.join(...settingsDirParts, rel))
    const buildGradle = `${resolvedDir}/build.gradle`.replace(/\/$/, '')
    assert.ok(
      zipPaths.includes(buildGradle),
      `zip missing ${buildGradle} for new File('${match[1]}') in ${settingsEntry}`,
    )
  }
}

const nativeDeps = { packages: new Set(['@capacitor/app']), cordovaPackages: new Set(), usesSPM: false, usesCocoaPods: true }

await t('should include package metadata for @capacitor dependencies in zip filter', () => {
  assert.equal(
    shouldIncludeFile('node_modules/@capacitor/app/package.json', 'ios', nativeDeps, 'ios'),
    true,
  )
  assert.equal(
    shouldIncludeFile('node_modules/@capacitor/app/README.md', 'ios', nativeDeps, 'ios'),
    false,
  )
  assert.equal(
    shouldIncludeFile('node_modules/@capacitor/app/ios/App.swift', 'ios', nativeDeps, 'ios'),
    true,
  )
})

await t('generated build zip includes @capacitor plugin package.json for CocoaPods path resolution', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^6.0.0',
          '@capacitor/app': '^6.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        appId: 'com.example.app',
        appName: 'Example',
        webDir: 'www',
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'ios', 'App', 'Podfile'),
      "platform :ios, '14.0'\npod '@capacitor/app', :path => '../../node_modules/@capacitor/app'\n",
    )

    writeFile(
      join(testRoot, 'ios', 'App', 'Podfile.lock'),
      'PODFILE: ["/node_modules/@capacitor/app"]\n',
    )

    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'package.json'),
      JSON.stringify({ name: '@capacitor/app', version: '6.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'CapacitorApp.podspec'),
      "Pod::Spec.new do |s|\n  s.name = 'CapacitorApp'\nend",
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'ios', 'Plugin.swift'),
      '// iOS source file',
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'README.md'),
      'should be filtered out',
    )
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'app', 'android', 'build.gradle'), '')

    await zipDirectory(testRoot, zipPath, 'ios', {
      ios: { path: 'ios' },
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(entries.includes('node_modules/@capacitor/app/package.json'), 'missing plugin package.json in zip')
    assert.ok(entries.includes('node_modules/@capacitor/app/CapacitorApp.podspec'), 'missing plugin podspec in zip')
    assert.ok(entries.includes('node_modules/@capacitor/app/ios/Plugin.swift'), 'missing plugin ios code in zip')
    assert.ok(!entries.includes('node_modules/@capacitor/app/README.md'), 'non-native plugin file was not filtered')
    assert.ok(entries.includes('ios/App/Podfile'), 'native platform folder not included')
    assert.ok(entries.includes('package.json'), 'root package.json not included')
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip includes Capacitor plugin for ios Podfile at platform root', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^6.0.0',
          '@capacitor/app': '^6.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        ios: {
          path: 'apps/native/ios',
        },
        appId: 'com.example.app',
        appName: 'Example',
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'apps/native/ios/Podfile'),
      "pod 'CapacitorApp', :path => '../../../node_modules/@capacitor/app'\n",
    )

    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'package.json'),
      JSON.stringify({ name: '@capacitor/app', version: '6.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'CapacitorApp.podspec'),
      "Pod::Spec.new do |s|\n  s.name = 'CapacitorApp'\nend",
    )

    await zipDirectory(testRoot, zipPath, 'ios', {
      ios: {
        path: 'apps/native/ios',
      },
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(entries.includes('node_modules/@capacitor/app/package.json'), 'missing plugin package.json in zip')
    assert.ok(entries.includes('apps/native/ios/Podfile'), 'root platform podfile not included')
    assert.ok(!entries.includes('apps/native/ios/App/Podfile'), 'unexpected nested podfile was included')
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip supports nested Capacitor Podfile paths in monorepo layouts', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^6.0.0',
          '@capacitor/app': '^6.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        ios: {
          path: 'apps/native/ios',
        },
        appId: 'com.example.app',
        appName: 'Example',
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'apps/native/ios/App/Podfile'),
      "platform :ios, '14.0'\npod 'CapacitorApp', :path => '../../../node_modules/@capacitor/app'\n",
    )
    writeFile(
      join(testRoot, 'apps/native/ios/App/CapApp-SPM/Package.swift'),
      'let package = Package(name: "CapApp-SPM", dependencies: [.package(name: "CapacitorApp", path: "../../../../../node_modules/.pnpm/@capacitor+app@6.0.0_@capacitor+core@6.0.0/node_modules/@capacitor/app")])\n',
    )

    writeFile(
      join(testRoot, 'apps/native/ios/App/Podfile.lock'),
      'PODFILE: ["/node_modules/@capacitor/app"]\n',
    )

    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'package.json'),
      JSON.stringify({ name: '@capacitor/app', version: '6.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'CapacitorApp.podspec'),
      "Pod::Spec.new do |s|\n  s.name = 'CapacitorApp'\nend",
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'Package.swift'),
      'let package = Package(name: "CapacitorApp")\n',
    )

    await zipDirectory(testRoot, zipPath, 'ios', {
      ios: {
        path: 'apps/native/ios',
      },
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(entries.includes('apps/native/ios/App/Podfile'), 'native platform podfile not included')
    assert.ok(entries.includes('node_modules/@capacitor/app/package.json'), 'missing plugin package.json in zip')
    assert.ok(entries.includes('node_modules/@capacitor/app/CapacitorApp.podspec'), 'missing plugin podspec in zip')
    assert.equal(
      zip.readAsText('apps/native/ios/App/CapApp-SPM/Package.swift'),
      'let package = Package(name: "CapApp-SPM", dependencies: [.package(name: "CapacitorApp", path: "../../../../../node_modules/@capacitor/app")])\n',
    )
    assert.ok(!entries.includes('apps/native/ios/Podfile.lock'), 'unexpected root lockfile was included')
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip rewrites bun isolated-store paths to flat node_modules (ios Package.swift)', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/action-sheet': '^8.1.1',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        ios: { path: 'ios' },
        appId: 'com.example.app',
        appName: 'Example',
      }, null, 2),
    )

    // `cap sync` run under bun's isolated linker bakes the .bun store path into Package.swift.
    writeFile(
      join(testRoot, 'ios/App/CapApp-SPM/Package.swift'),
      'let package = Package(name: "CapApp-SPM", dependencies: [.package(name: "CapacitorActionSheet", path: "../../../node_modules/.bun/@capacitor+action-sheet@8.1.1+1b808583819c2ac6/node_modules/@capacitor/action-sheet")])\n',
    )

    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'action-sheet', 'package.json'),
      JSON.stringify({ name: '@capacitor/action-sheet', version: '8.1.1' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'action-sheet', 'Package.swift'),
      'let package = Package(name: "CapacitorActionSheet")\n',
    )

    await zipDirectory(testRoot, zipPath, 'ios', {
      ios: { path: 'ios' },
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(entries.includes('node_modules/@capacitor/action-sheet/package.json'), 'missing plugin package.json in zip')
    assert.equal(
      zip.readAsText('ios/App/CapApp-SPM/Package.swift'),
      'let package = Package(name: "CapApp-SPM", dependencies: [.package(name: "CapacitorActionSheet", path: "../../../node_modules/@capacitor/action-sheet")])\n',
    )
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip normalizes Windows path separators in ios Package.swift', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/app': '^8.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        ios: { path: 'ios' },
        appId: 'com.example.app',
        appName: 'Example',
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'ios/App/CapApp-SPM/Package.swift'),
      'let package = Package(name: "CapApp-SPM", dependencies: [.package(name: "CapacitorApp", path: "..\\..\\..\\node_modules\\@capacitor\\app")])\n',
    )

    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'package.json'),
      JSON.stringify({ name: '@capacitor/app', version: '8.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'Package.swift'),
      'let package = Package(name: "CapacitorApp")\n',
    )

    await zipDirectory(testRoot, zipPath, 'ios', {
      ios: { path: 'ios' },
    })

    const zip = new AdmZip(zipPath)
    assert.equal(
      zip.readAsText('ios/App/CapApp-SPM/Package.swift'),
      'let package = Package(name: "CapApp-SPM", dependencies: [.package(name: "CapacitorApp", path: "../../../node_modules/@capacitor/app")])\n',
    )
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip rewrites bun isolated-store paths to flat node_modules (android settings.gradle)', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/action-sheet': '^8.1.1',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        android: { path: 'android' },
        appId: 'com.example.app',
        appName: 'Example',
      }, null, 2),
    )

    // `cap sync` run under bun's isolated linker bakes the .bun store path into settings.gradle.
    writeFile(
      join(testRoot, 'android/capacitor.settings.gradle'),
      'include \':capacitor-action-sheet\'\nproject(\':capacitor-action-sheet\').projectDir = new File(\'../node_modules/.bun/@capacitor+action-sheet@8.1.1+1b808583819c2ac6/node_modules/@capacitor/action-sheet/android\')\n',
    )

    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'action-sheet', 'package.json'),
      JSON.stringify({ name: '@capacitor/action-sheet', version: '8.1.1' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'action-sheet', 'android', 'build.gradle'),
      'apply plugin: \'com.android.library\'\n',
    )

    await zipDirectory(testRoot, zipPath, 'android', {
      android: { path: 'android' },
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(entries.includes('node_modules/@capacitor/action-sheet/android/build.gradle'), 'missing plugin android build.gradle in zip')
    assert.equal(
      zip.readAsText('android/capacitor.settings.gradle'),
      'include \':capacitor-action-sheet\'\nproject(\':capacitor-action-sheet\').projectDir = new File(\'../node_modules/@capacitor/action-sheet/android\')\n',
    )
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip includes SPM and CocoaPods metadata when both managers are configured', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^6.0.0',
          '@capacitor/app': '^6.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        ios: {
          path: 'ios',
        },
        appId: 'com.example.app',
        appName: 'Example',
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'ios/App/CapApp-SPM/Package.swift'),
      'let package = Package(name: "CapAppSPM", dependencies: [.package(name: "CapacitorApp", path: "../../../node_modules/@capacitor/app")])\n',
    )

    writeFile(
      join(testRoot, 'ios/App/Podfile'),
      "pod 'CapacitorApp', :path => '../../node_modules/@capacitor/app'\n",
    )

    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'package.json'),
      JSON.stringify({ name: '@capacitor/app', version: '6.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'CapacitorApp.podspec'),
      "Pod::Spec.new do |s|\n  s.name = 'CapacitorApp'\nend",
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'Package.swift'),
      'let package = Package(name: "CapacitorApp")\n',
    )

    await zipDirectory(testRoot, zipPath, 'ios', {
      ios: {
        path: 'ios',
      },
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(entries.includes('node_modules/@capacitor/app/package.json'), 'missing plugin package.json in zip')
    assert.ok(entries.includes('node_modules/@capacitor/app/CapacitorApp.podspec'), 'missing plugin podspec in zip')
    assert.ok(entries.includes('node_modules/@capacitor/app/Package.swift'), 'missing plugin Package.swift in zip')
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})
await t('generated build zip includes Cordova plugin files referenced from capacitor-cordova-android-plugins/build.gradle', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^6.0.0',
          '@capacitor/android': '^6.0.0',
          'onesignal-cordova-plugin': '^5.3.0',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        appId: 'com.example.app',
        appName: 'Example',
        webDir: 'www',
      }, null, 2),
    )

    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')

    // Capacitor settings.gradle only lists @capacitor/android — Cordova plugins are not here.
    writeFile(
      join(testRoot, 'android', 'capacitor.settings.gradle'),
      "include ':capacitor-android'\nproject(':capacitor-android').projectDir = new File('../node_modules/@capacitor/android/capacitor')\n",
    )

    // Cordova plugins are wired via apply from in this generated file.
    writeFile(
      join(testRoot, 'android', 'capacitor-cordova-android-plugins', 'build.gradle'),
      "apply from: \"cordova.variables.gradle\"\napply from: \"../../node_modules/onesignal-cordova-plugin/build-extras-onesignal.gradle\"\n",
    )

    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'android', 'package.json'),
      JSON.stringify({ name: '@capacitor/android', version: '6.0.0' }),
    )

    writeFile(
      join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'package.json'),
      JSON.stringify({ name: 'onesignal-cordova-plugin', version: '5.3.0' }),
    )
    writeFile(
      join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'build-extras-onesignal.gradle'),
      "// Onesignal extras\n",
    )
    writeFile(
      join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'plugin.xml'),
      "<plugin />\n",
    )
    writeFile(
      join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'src', 'android', 'OneSignal.java'),
      "package com.onesignal;",
    )

    // Simulated bundled transitive dependency that must NOT be included.
    writeFile(
      join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'node_modules', 'bundled-dep', 'package.json'),
      JSON.stringify({ name: 'bundled-dep', version: '1.0.0' }),
    )
    writeFile(
      join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'node_modules', 'bundled-dep', 'index.js'),
      "module.exports = {}",
    )

    await zipDirectory(testRoot, zipPath, 'android', {
      android: { path: 'android' },
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(
      entries.includes('node_modules/onesignal-cordova-plugin/build-extras-onesignal.gradle'),
      'missing Cordova plugin gradle script referenced via apply from',
    )
    assert.ok(
      entries.includes('node_modules/onesignal-cordova-plugin/plugin.xml'),
      'missing Cordova plugin.xml at package root',
    )
    assert.ok(
      entries.includes('node_modules/onesignal-cordova-plugin/src/android/OneSignal.java'),
      'missing Cordova plugin native source under src/android',
    )
    assert.ok(
      entries.includes('node_modules/onesignal-cordova-plugin/package.json'),
      'missing Cordova plugin package.json',
    )
    assert.ok(
      entries.includes('android/capacitor-cordova-android-plugins/build.gradle'),
      'missing capacitor-cordova-android-plugins build.gradle',
    )
    assert.ok(
      !entries.some(e => e.startsWith('node_modules/onesignal-cordova-plugin/node_modules/')),
      'bundled transitive deps under cordova plugin must be excluded',
    )
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip can pull native pnpm workspace packages from an explicit node_modules root', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const workspaceRoot = join(testRoot, 'typescript')
  const projectRoot = join(workspaceRoot, 'apps', 'pay-tablet')
  const zipPath = join(testRoot, 'build.zip')
  const keepAwakePath = join(
    workspaceRoot,
    'node_modules',
    '.pnpm',
    '@capacitor-community+keep-awake@8.0.0_@capacitor+core@8.2.0',
    'node_modules',
    '@capacitor-community',
    'keep-awake',
  )

  try {
    writeFile(
      join(projectRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor-community/keep-awake': '^8.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(projectRoot, 'capacitor.config.json'),
      JSON.stringify({
        ios: {
          path: 'ios',
        },
        appId: 'com.example.pay',
        appName: 'Pay Tablet',
      }, null, 2),
    )

    writeFile(
      join(projectRoot, 'ios', 'App', 'Podfile'),
      "platform :ios, '14.0'\npod 'CapacitorCommunityKeepAwake', :path => '../../node_modules/@capacitor-community/keep-awake'\n",
    )
    writeFile(
      join(projectRoot, 'ios', 'App', 'CapApp-SPM', 'Package.swift'),
      'let package = Package(name: "CapApp-SPM", dependencies: [.package(name: "CapacitorCommunityKeepAwake", path: "../../../../../node_modules/.pnpm/@capacitor-community+keep-awake@8.0.0_@capacitor+core@8.2.0/node_modules/@capacitor-community/keep-awake")])\n',
    )

    writeFile(
      join(keepAwakePath, 'package.json'),
      JSON.stringify({ name: '@capacitor-community/keep-awake', version: '8.0.0' }, null, 2),
    )
    writeFile(
      join(keepAwakePath, 'Package.swift'),
      'let package = Package(name: "CapacitorCommunityKeepAwake")\n',
    )
    writeFile(
      join(keepAwakePath, 'KeepAwake.podspec'),
      "Pod::Spec.new do |s|\n  s.name = 'KeepAwake'\nend",
    )
    writeFile(
      join(keepAwakePath, 'ios', 'KeepAwakePlugin.swift'),
      '// iOS source file',
    )

    await zipDirectory(projectRoot, zipPath, 'ios', {
      ios: {
        path: 'ios',
      },
    }, {
      nodeModules: join(workspaceRoot, 'node_modules'),
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(entries.includes('node_modules/@capacitor-community/keep-awake/package.json'), 'missing workspace plugin package.json in zip')
    assert.ok(entries.includes('node_modules/@capacitor-community/keep-awake/Package.swift'), 'missing workspace plugin Package.swift in zip')
    assert.ok(entries.includes('node_modules/@capacitor-community/keep-awake/KeepAwake.podspec'), 'missing workspace plugin podspec in zip')
    assert.ok(entries.includes('node_modules/@capacitor-community/keep-awake/ios/KeepAwakePlugin.swift'), 'missing workspace plugin ios code in zip')
    assert.ok(entries.includes('ios/App/Podfile'), 'native platform folder not included')
    assert.equal(
      zip.readAsText('ios/App/CapApp-SPM/Package.swift'),
      'let package = Package(name: "CapApp-SPM", dependencies: [.package(name: "CapacitorCommunityKeepAwake", path: "../../../node_modules/@capacitor-community/keep-awake")])\n',
    )
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('isolated store listings are reused per root and refreshed for each archive', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capgo-build-zip-stores-'))
  const app = join(root, 'app')
  const zipPath = join(root, 'build.zip')
  const explicit = join(root, 'extra', 'node_modules')
  const pnpm = join(explicit, '.pnpm')
  const bun = join(explicit, '.bun')
  const ancestor = join(root, 'node_modules', '.pnpm')
  const archive = () => zipDirectory(app, zipPath, 'android', {}, { nodeModules: explicit })
  const install = (store, name, version) => {
    writeFile(join(store, `@scope+${name}@${version}`, 'node_modules', '@scope', name, 'android', 'build.gradle'), version)
  }
  const listing = spyOn(fs, 'readdirSync')
  try {
    writeFile(join(app, 'android', 'capacitor.settings.gradle'),
      ['first', 'second', 'third', 'late'].map(name => `new File('../node_modules/@scope/${name}/android')`).join('\n'))
    install(pnpm, 'first', '1.0.0_@peer+dep@2.0.0')
    install(bun, 'first', '2.0.0')
    install(bun, 'second', '1.0.0+abcd')
    install(ancestor, 'third', '3.0.0')
    writeFile(join(bun, '@scope+second@ignored'), 'not a directory')

    await archive()
    for (const store of [pnpm, bun, ancestor])
      assert.equal(listing.mock.calls.filter(([path]) => path === store).length, 1, store)
    const zip = new AdmZip(zipPath)
    assert.equal(zip.readAsText('node_modules/@scope/first/android/build.gradle'), '1.0.0_@peer+dep@2.0.0')
    assert.equal(zip.readAsText('node_modules/@scope/second/android/build.gradle'), '1.0.0+abcd')
    assert.equal(zip.readAsText('node_modules/@scope/third/android/build.gradle'), '3.0.0')
    assert.equal(zip.getEntry('node_modules/@scope/late/android/build.gradle'), null)

    install(pnpm, 'late', '4.0.0')
    await archive()
    assert.equal(new AdmZip(zipPath).readAsText('node_modules/@scope/late/android/build.gradle'), '4.0.0')

    install(bun, 'second', '2.0.0+abcd')
    await assert.rejects(archive, /Multiple bun store entries found for @scope\/second/)
  }
  finally {
    listing.mockRestore()
    rmSync(root, { recursive: true, force: true })
  }
})

await t('generated build zip rejects ambiguous pnpm workspace package versions', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-filter-'))
  const workspaceRoot = join(testRoot, 'typescript')
  const projectRoot = join(workspaceRoot, 'apps', 'pay-tablet')
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(projectRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor-community/keep-awake': '^8.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(projectRoot, 'capacitor.config.json'),
      JSON.stringify({
        ios: {
          path: 'ios',
        },
        appId: 'com.example.pay',
        appName: 'Pay Tablet',
      }, null, 2),
    )

    writeFile(
      join(projectRoot, 'ios', 'App', 'Podfile'),
      "platform :ios, '14.0'\npod 'CapacitorCommunityKeepAwake', :path => '../../node_modules/@capacitor-community/keep-awake'\n",
    )

    for (const version of ['8.0.0', '8.1.0']) {
      writeFile(
        join(
          workspaceRoot,
          'node_modules',
          '.pnpm',
          `@capacitor-community+keep-awake@${version}_@capacitor+core@8.2.0`,
          'node_modules',
          '@capacitor-community',
          'keep-awake',
          'package.json',
        ),
        JSON.stringify({ name: '@capacitor-community/keep-awake', version }, null, 2),
      )
    }

    await assert.rejects(
      () => zipDirectory(projectRoot, zipPath, 'ios', {
        ios: {
          path: 'ios',
        },
      }, {
        nodeModules: join(workspaceRoot, 'node_modules'),
      }),
      /Multiple pnpm store entries found for @capacitor-community\/keep-awake/,
    )
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip preserves internal XCFramework symlinks while following package-level symlinks', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-symlinks-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({ name: 'symlink-test', version: '1.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({ appId: 'com.example.symlinks', appName: 'Symlinks', webDir: 'www' }, null, 2),
    )
    writeFile(
      join(testRoot, 'ios', 'App', 'Podfile'),
      "platform :ios, '14.0'\npod 'MyPlugin', :path => '../../node_modules/@scope/my-plugin'\n",
    )

    // Simulated signed XCFramework slice with Mac Catalyst versioned framework symlinks under ios/App/Pods
    const fwRoot = join(
      testRoot,
      'ios',
      'App',
      'Pods',
      'BrazeKit',
      'BrazeKit.xcframework',
      'ios-arm64_x86_64-maccatalyst',
      'BrazeKit.framework',
    )
    writeFile(join(fwRoot, 'Versions', 'A', 'BrazeKit'), 'binary-payload')
    writeFile(join(fwRoot, 'Versions', 'A', 'Headers', 'BrazeKit.h'), '// header\n')
    writeFile(join(fwRoot, 'Versions', 'A', 'Resources', 'Info.plist'), '<plist></plist>\n')
    symlinkSync('A', join(fwRoot, 'Versions', 'Current'))
    symlinkSync('Versions/Current/Headers', join(fwRoot, 'Headers'))
    symlinkSync('Versions/Current/Resources', join(fwRoot, 'Resources'))
    symlinkSync('Versions/Current/BrazeKit', join(fwRoot, 'BrazeKit'))

    // pnpm-style package symlink at node_modules/@scope/my-plugin MUST be followed,
    // while internal symlinks inside the plugin's ios/ XCFramework MUST be preserved.
    const realPkgDir = join(testRoot, 'node_modules', '.pnpm', '@scope+my-plugin@1.0.0', 'node_modules', '@scope', 'my-plugin')
    writeFile(join(realPkgDir, 'package.json'), JSON.stringify({ name: '@scope/my-plugin', version: '1.0.0' }))
    writeFile(join(realPkgDir, 'MyPlugin.podspec'), "Pod::Spec.new do |s|\n  s.name = 'MyPlugin'\nend\n")
    const pluginFwRoot = join(realPkgDir, 'ios', 'Vendor.xcframework', 'macos-arm64', 'Vendor.framework')
    writeFile(join(pluginFwRoot, 'Versions', 'A', 'Vendor'), 'vendor-binary')
    symlinkSync('A', join(pluginFwRoot, 'Versions', 'Current'))
    symlinkSync('Versions/Current/Vendor', join(pluginFwRoot, 'Vendor'))

    mkdirSync(join(testRoot, 'node_modules', '@scope'), { recursive: true })
    symlinkSync(
      '../.pnpm/@scope+my-plugin@1.0.0/node_modules/@scope/my-plugin',
      join(testRoot, 'node_modules', '@scope', 'my-plugin'),
    )

    // External relative symlink escaping ios/ must NOT be stored as a zip symlink.
    writeFile(join(testRoot, 'external-note.txt'), 'copied-not-linked')
    symlinkSync('../../external-note.txt', join(testRoot, 'ios', 'App', 'escaped-link.txt'))

    // Internal symlink pointing into an excluded directory (build/) must be
    // dereferenced instead of leaving a dangling symlink.
    writeFile(join(testRoot, 'ios', 'App', 'build', 'generated', 'Foo.swift'), '// generated swift\n')
    symlinkSync('build/generated', join(testRoot, 'ios', 'App', 'Sources'))

    await zipDirectory(testRoot, zipPath, 'ios', { ios: { path: 'ios' } })

    const zip = new AdmZip(zipPath)
    const entryNames = zip.getEntries().map(entry => entry.entryName)

    const assertZipSymlink = (entryName, expectedTarget) => {
      const entry = zip.getEntry(entryName)
      assert.ok(entry, `missing symlink entry ${entryName}`)
      assert.equal(entry.header.made >>> 8, 3, `${entryName} should use UNIX made-by`)
      assert.equal((entry.header.attr >>> 16) & 0o170000, 0o120000, `${entryName} should have UNIX symlink mode`)
      assert.equal(entry.getData().toString('utf-8'), expectedTarget)
    }

    const base = 'ios/App/Pods/BrazeKit/BrazeKit.xcframework/ios-arm64_x86_64-maccatalyst/BrazeKit.framework'
    assertZipSymlink(`${base}/Versions/Current`, 'A')
    assertZipSymlink(`${base}/Headers`, 'Versions/Current/Headers')
    assertZipSymlink(`${base}/Resources`, 'Versions/Current/Resources')
    assertZipSymlink(`${base}/BrazeKit`, 'Versions/Current/BrazeKit')
    // Must not duplicate files under dereferenced symlink paths.
    assert.ok(!entryNames.includes(`${base}/Headers/BrazeKit.h`), 'symlinked Headers directory should not be flattened')
    assert.ok(!entryNames.includes(`${base}/Versions/Current/BrazeKit`), 'symlinked Versions/Current should not be flattened')

    // Top-level pnpm package symlink followed, inner XCFramework symlinks preserved.
    assert.ok(entryNames.includes('node_modules/@scope/my-plugin/package.json'), 'package symlink should be followed')
    assert.ok(entryNames.includes('node_modules/@scope/my-plugin/MyPlugin.podspec'), 'package podspec should be included')
    const pluginBase = 'node_modules/@scope/my-plugin/ios/Vendor.xcframework/macos-arm64/Vendor.framework'
    assertZipSymlink(`${pluginBase}/Versions/Current`, 'A')
    assertZipSymlink(`${pluginBase}/Vendor`, 'Versions/Current/Vendor')

    // Escaping symlink must be materialized as a regular file, not a zip symlink.
    const escaped = zip.getEntry('ios/App/escaped-link.txt')
    assert.ok(escaped, 'escaped link target should still be included as regular file')
    assert.notEqual((escaped.header.attr >>> 16) & 0o170000, 0o120000, 'escaping symlink must not be stored as zip symlink')
    assert.equal(escaped.getData().toString('utf-8'), 'copied-not-linked')

    // Symlink pointing into excluded build/ must be dereferenced so Foo.swift is archived.
    assert.equal(zip.getEntry('ios/App/Sources'), null, 'symlink into excluded dir must not be stored as a dangling zip symlink')
    const generatedSwift = zip.getEntry('ios/App/Sources/Foo.swift')
    assert.ok(generatedSwift, 'dereferenced file from excluded dir target should be archived')
    assert.equal(generatedSwift.getData().toString('utf-8'), '// generated swift\n')

    // Verify system `unzip` restores real symlinks when available (macOS/Linux).
    const unzipCheck = spawnSync('unzip', ['-v'], { encoding: 'utf8' })
    if (unzipCheck.status === 0) {
      const extracted = join(testRoot, 'extracted')
      mkdirSync(extracted, { recursive: true })
      const res = spawnSync('unzip', ['-q', zipPath, '-d', extracted], { encoding: 'utf8' })
      assert.equal(res.status, 0, res.stderr || res.stdout)
      const currentLink = join(extracted, base, 'Versions', 'Current')
      assert.ok(lstatSync(currentLink).isSymbolicLink(), 'unzipped Versions/Current should be a symlink')
      assert.equal(readlinkSync(currentLink), 'A')
      const headersLink = join(extracted, base, 'Headers')
      assert.ok(lstatSync(headersLink).isSymbolicLink(), 'unzipped Headers should be a symlink')
      assert.equal(readlinkSync(headersLink), 'Versions/Current/Headers')
    }
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated android build zip hoists workspace node_modules and rewrites deep settings.gradle paths', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-android-workspace-'))
  const workspaceRoot = join(testRoot, 'workspace')
  const projectRoot = join(workspaceRoot, 'apps', 'com.example.app')
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(projectRoot, 'package.json'),
      JSON.stringify({
        name: 'com.example.app',
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/android': '^8.0.0',
          '@capacitor/app': '^8.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(projectRoot, 'capacitor.config.json'),
      JSON.stringify({
        android: { path: 'android' },
        appId: 'com.example.app',
        appName: 'Example',
        webDir: 'www',
      }, null, 2),
    )

    writeFile(
      join(projectRoot, 'android', 'capacitor.settings.gradle'),
      [
        'include \':capacitor-android\'',
        'include \':capacitor-app\'',
        'project(\':capacitor-android\').projectDir = new File(\'../../../node_modules/@capacitor/android/capacitor\')',
        'project(\':capacitor-app\').projectDir = new File(\'../../../node_modules/@capacitor/app/android\')',
        '',
      ].join('\n'),
    )

    writeFile(join(projectRoot, 'www', 'index.html'), '<!doctype html><html></html>')

    writeFile(
      join(workspaceRoot, 'node_modules', '@capacitor', 'android', 'package.json'),
      JSON.stringify({ name: '@capacitor/android', version: '8.0.0' }, null, 2),
    )
    writeFile(
      join(workspaceRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'),
      'apply plugin: \'com.android.library\'\n',
    )
    writeFile(
      join(workspaceRoot, 'node_modules', '@capacitor', 'app', 'package.json'),
      JSON.stringify({ name: '@capacitor/app', version: '8.0.0' }, null, 2),
    )
    writeFile(
      join(workspaceRoot, 'node_modules', '@capacitor', 'app', 'android', 'build.gradle'),
      'apply plugin: \'com.android.library\'\n',
    )

    await zipDirectory(projectRoot, zipPath, 'android', {
      android: { path: 'android' },
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(entries.includes('node_modules/@capacitor/android/capacitor/build.gradle'), 'missing @capacitor/android in zip')
    assert.ok(entries.includes('node_modules/@capacitor/app/android/build.gradle'), 'missing @capacitor/app in zip')
    assert.equal(
      zip.readAsText('android/capacitor.settings.gradle'),
      [
        'include \':capacitor-android\'',
        'include \':capacitor-app\'',
        'project(\':capacitor-android\').projectDir = new File(\'../node_modules/@capacitor/android/capacitor\')',
        'project(\':capacitor-app\').projectDir = new File(\'../node_modules/@capacitor/app/android\')',
        '',
      ].join('\n'),
    )
    assertCapacitorSettingsGradleResolves(zip)
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated android build zip resolves bun isolated-store settings.gradle paths without --node-modules', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-android-bun-'))
  const zipPath = join(testRoot, 'build.zip')
  const bunPackageDir = join(
    testRoot,
    'node_modules',
    '.bun',
    '@capacitor+app@8.0.0+abcd1234',
    'node_modules',
    '@capacitor',
    'app',
  )

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/android': '^8.0.0',
          '@capacitor/app': '^8.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        android: { path: 'android' },
        appId: 'com.example.app',
        appName: 'Example',
        webDir: 'www',
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'android', 'capacitor.settings.gradle'),
      [
        'include \':capacitor-android\'',
        'include \':capacitor-app\'',
        'project(\':capacitor-android\').projectDir = new File(\'../node_modules/@capacitor/android/capacitor\')',
        'project(\':capacitor-app\').projectDir = new File(\'../node_modules/.bun/@capacitor+app@8.0.0+abcd1234/node_modules/@capacitor/app/android\')',
        '',
      ].join('\n'),
    )

    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')

    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'android', 'package.json'),
      JSON.stringify({ name: '@capacitor/android', version: '8.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'),
      'apply plugin: \'com.android.library\'\n',
    )

    writeFile(join(bunPackageDir, 'package.json'), JSON.stringify({ name: '@capacitor/app', version: '8.0.0' }, null, 2))
    writeFile(join(bunPackageDir, 'android', 'build.gradle'), 'apply plugin: \'com.android.library\'\n')

    await zipDirectory(testRoot, zipPath, 'android', {
      android: { path: 'android' },
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName).sort()

    assert.ok(entries.includes('node_modules/@capacitor/app/android/build.gradle'), 'missing bun-resolved plugin in zip')
    assert.equal(
      zip.readAsText('android/capacitor.settings.gradle').includes('../node_modules/@capacitor/app/android'),
      true,
      'settings.gradle should point at flat node_modules path',
    )
    assertCapacitorSettingsGradleResolves(zip)
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated android build zip keeps single-level settings.gradle paths (regression)', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-android-flat-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/android': '^8.0.0',
          '@capacitor/app': '^8.0.0',
        },
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({
        android: { path: 'android' },
        appId: 'com.example.app',
        appName: 'Example',
        webDir: 'www',
      }, null, 2),
    )

    writeFile(
      join(testRoot, 'android', 'capacitor.settings.gradle'),
      [
        'include \':capacitor-android\'',
        'include \':capacitor-app\'',
        'project(\':capacitor-android\').projectDir = new File(\'../node_modules/@capacitor/android/capacitor\')',
        'project(\':capacitor-app\').projectDir = new File(\'../node_modules/@capacitor/app/android\')',
        '',
      ].join('\n'),
    )

    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')

    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'android', 'package.json'),
      JSON.stringify({ name: '@capacitor/android', version: '8.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'),
      'apply plugin: \'com.android.library\'\n',
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'package.json'),
      JSON.stringify({ name: '@capacitor/app', version: '8.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'app', 'android', 'build.gradle'),
      'apply plugin: \'com.android.library\'\n',
    )

    await zipDirectory(testRoot, zipPath, 'android', {
      android: { path: 'android' },
    })

    const zip = new AdmZip(zipPath)
    assertCapacitorSettingsGradleResolves(zip)
    assert.ok(
      zip.getEntries().some(entry => entry.entryName === 'node_modules/@capacitor/app/android/build.gradle'),
      'missing @capacitor/app android sources',
    )
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated android build zip preserves apply from prefixes in native plugin android build scripts', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-native-plugin-apply-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/android': '^8.0.0',
          'example-plugin': '^1.0.0',
        },
      }, null, 2),
    )
    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({ android: { path: 'android' }, appId: 'com.example.app', appName: 'Example', webDir: 'www' }, null, 2),
    )
    writeFile(
      join(testRoot, 'android', 'capacitor.settings.gradle'),
      [
        'include \':capacitor-android\'',
        'include \':example-plugin\'',
        'project(\':capacitor-android\').projectDir = new File(\'../node_modules/@capacitor/android/capacitor\')',
        'project(\':example-plugin\').projectDir = new File(\'../node_modules/example-plugin/android\')',
        '',
      ].join('\n'),
    )
    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'package.json'), JSON.stringify({ name: '@capacitor/android', version: '8.0.0' }))
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'), 'apply plugin: \'com.android.library\'\n')
    writeFile(join(testRoot, 'node_modules', 'example-plugin', 'package.json'), JSON.stringify({ name: 'example-plugin', version: '1.0.0' }))
    writeFile(
      join(testRoot, 'node_modules', 'example-plugin', 'android', 'build.gradle'),
      'apply from: "../../../node_modules/example-plugin/android/helper.gradle"\n',
    )
    writeFile(join(testRoot, 'node_modules', 'example-plugin', 'android', 'helper.gradle'), '// helper\n')

    await zipDirectory(testRoot, zipPath, 'android', { android: { path: 'android' } })

    const zip = new AdmZip(zipPath)
    const pluginBuild = zip.readAsText('node_modules/example-plugin/android/build.gradle')
    assert.equal(
      pluginBuild,
      'apply from: "../../../node_modules/example-plugin/android/helper.gradle"\n',
      'native plugin android build.gradle must keep its own subproject-relative apply from prefix',
    )
    assert.ok(zip.getEntries().some(entry => entry.entryName === 'node_modules/example-plugin/android/helper.gradle'), 'missing helper.gradle in zip')
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated android build zip preserves apply from prefixes in packaged Cordova gradle extensions', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-cordova-nested-apply-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/android': '^8.0.0',
          'example-plugin': '^1.0.0',
        },
      }, null, 2),
    )
    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({ android: { path: 'android' }, appId: 'com.example.app', appName: 'Example', webDir: 'www' }, null, 2),
    )
    writeFile(
      join(testRoot, 'android', 'capacitor.settings.gradle'),
      "include ':capacitor-android'\nproject(':capacitor-android').projectDir = new File('../node_modules/@capacitor/android/capacitor')\n",
    )
    writeFile(
      join(testRoot, 'android', 'capacitor-cordova-android-plugins', 'build.gradle'),
      'apply from: "cordova.variables.gradle"\napply from: "../../node_modules/example-plugin/outer.gradle"\n',
    )
    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'package.json'), JSON.stringify({ name: '@capacitor/android', version: '8.0.0' }))
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'), 'apply plugin: \'com.android.library\'\n')
    writeFile(join(testRoot, 'node_modules', 'example-plugin', 'package.json'), JSON.stringify({ name: 'example-plugin', version: '1.0.0' }))
    writeFile(
      join(testRoot, 'node_modules', 'example-plugin', 'outer.gradle'),
      'apply from: "../../node_modules/example-plugin/helper.gradle"\n',
    )
    writeFile(join(testRoot, 'node_modules', 'example-plugin', 'helper.gradle'), '// helper\n')

    await zipDirectory(testRoot, zipPath, 'android', { android: { path: 'android' } })

    const zip = new AdmZip(zipPath)
    const outer = zip.readAsText('node_modules/example-plugin/outer.gradle')
    assert.equal(
      outer,
      'apply from: "../../node_modules/example-plugin/helper.gradle"\n',
      'nested apply from in a packaged extension must keep the capacitor-cordova-android-plugins project-relative prefix',
    )
    assert.ok(zip.getEntries().some(entry => entry.entryName === 'node_modules/example-plugin/helper.gradle'), 'missing helper.gradle in zip')
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated android build zip ignores gradle includes that escape node_modules via ..', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-traversal-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/android': '^8.0.0',
        },
      }, null, 2),
    )
    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({ android: { path: 'android' }, appId: 'com.example.app', appName: 'Example', webDir: 'www' }, null, 2),
    )
    writeFile(
      join(testRoot, 'android', 'capacitor.settings.gradle'),
      [
        'include \':capacitor-android\'',
        'project(\':capacitor-android\').projectDir = new File(\'../node_modules/@capacitor/android/capacitor\')',
        'project(\':evil\').projectDir = new File(\'../../node_modules/@capacitor/app/../../.env\')',
        '',
      ].join('\n'),
    )
    writeFile(
      join(testRoot, 'android', 'capacitor-cordova-android-plugins', 'build.gradle'),
      'apply from: "cordova.variables.gradle"\napply from: "../../node_modules/../harmless.gradle"\n',
    )
    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(join(testRoot, '.env'), 'SECRET=value\n')
    writeFile(join(testRoot, 'harmless.gradle'), '// project root marker\n')
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'android', 'package.json'),
      JSON.stringify({ name: '@capacitor/android', version: '8.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'),
      'apply plugin: \'com.android.library\'\n',
    )

    await zipDirectory(testRoot, zipPath, 'android', { android: { path: 'android' } })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName)
    assert.ok(!entries.includes('.env'), '.env must not be archived from traversal gradle include')
    assert.ok(!entries.some(name => name === '.env' || name.endsWith('/.env')), 'no .env path in zip')
    assert.ok(!entries.some(name => name.endsWith('harmless.gradle')), 'cordova apply from with .. must not archive project-root gradle')
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated android build zip rewrites new File paths from nested android/app/build.gradle using file depth', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-android-app-module-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        dependencies: {
          '@capacitor/core': '^8.0.0',
          '@capacitor/android': '^8.0.0',
          'onesignal-cordova-plugin': '^5.3.0',
        },
      }, null, 2),
    )
    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({ android: { path: 'android' }, appId: 'com.example.app', appName: 'Example', webDir: 'www' }, null, 2),
    )
    writeFile(
      join(testRoot, 'android', 'capacitor.settings.gradle'),
      "include ':capacitor-android'\nproject(':capacitor-android').projectDir = new File('../node_modules/@capacitor/android/capacitor')\n",
    )
    writeFile(
      join(testRoot, 'android', 'app', 'build.gradle'),
      'def pluginRoot = new File(\'../../../node_modules/onesignal-cordova-plugin/build-extras.gradle\')\n',
    )
    writeFile(join(testRoot, 'www', 'index.html'), '<!doctype html><html></html>')
    writeFile(
      join(testRoot, 'android', 'capacitor-cordova-android-plugins', 'build.gradle'),
      'apply from: "cordova.variables.gradle"\napply from: "../../node_modules/onesignal-cordova-plugin/build-extras-onesignal.gradle"\n',
    )
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'package.json'), JSON.stringify({ name: '@capacitor/android', version: '8.0.0' }))
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'), 'apply plugin: \'com.android.library\'\n')
    writeFile(join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'package.json'), JSON.stringify({ name: 'onesignal-cordova-plugin', version: '5.3.0' }))
    writeFile(join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'build-extras.gradle'), '// extras\n')
    writeFile(join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'build-extras-onesignal.gradle'), '// onesignal\n')

    await zipDirectory(testRoot, zipPath, 'android', { android: { path: 'android' } })

    const zip = new AdmZip(zipPath)
    assert.equal(
      zip.readAsText('android/app/build.gradle'),
      'def pluginRoot = new File(\'../../node_modules/onesignal-cordova-plugin/build-extras.gradle\')\n',
      'new File in android/app/build.gradle must use module-relative ../ prefix',
    )
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated android build zip resolves each package from one root and keeps new File paths in package scripts', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-android-oneroot-'))
  const projectRoot = join(workspaceRoot, 'apps', 'app')
  const zipPath = join(workspaceRoot, 'build.zip')

  try {
    writeFile(
      join(projectRoot, 'package.json'),
      JSON.stringify({ dependencies: { '@capacitor/core': '^8.0.0', '@capacitor/android': '^8.0.0', '@capacitor/app': '^8.0.0' } }, null, 2),
    )
    writeFile(
      join(projectRoot, 'capacitor.config.json'),
      JSON.stringify({ android: { path: 'android' }, appId: 'com.example.app', appName: 'Example', webDir: 'www' }, null, 2),
    )
    writeFile(
      join(projectRoot, 'android', 'capacitor.settings.gradle'),
      [
        'include \':capacitor-android\'',
        'include \':capacitor-app\'',
        'project(\':capacitor-android\').projectDir = new File(\'../node_modules/@capacitor/android/capacitor\')',
        'project(\':capacitor-app\').projectDir = new File(\'../node_modules/@capacitor/app/android\')',
        '',
      ].join('\n'),
    )
    writeFile(join(projectRoot, 'www', 'index.html'), '<!doctype html><html></html>')

    // App-local @capacitor/app (resolved) and @capacitor/android; ancestor has another @capacitor/app
    // with an extra file, plus two pnpm store entries that would throw if the ancestor were scanned.
    writeFile(join(projectRoot, 'node_modules', '@capacitor', 'android', 'package.json'), JSON.stringify({ name: '@capacitor/android', version: '8.0.0' }))
    writeFile(join(projectRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'), 'apply plugin: \'com.android.library\'\n')
    writeFile(join(projectRoot, 'node_modules', '@capacitor', 'app', 'package.json'), JSON.stringify({ name: '@capacitor/app', version: '8.0.0' }))
    writeFile(
      join(projectRoot, 'node_modules', '@capacitor', 'app', 'android', 'build.gradle'),
      'def helper = new File(\'../node_modules/@capacitor/app/android/helper.txt\')\n',
    )
    writeFile(join(workspaceRoot, 'node_modules', '@capacitor', 'app', 'package.json'), JSON.stringify({ name: '@capacitor/app', version: '9.0.0' }))
    writeFile(join(workspaceRoot, 'node_modules', '@capacitor', 'app', 'android', 'ancestor-only.gradle'), '// v9\n')
    writeFile(join(workspaceRoot, 'node_modules', '.pnpm', '@capacitor+app@8.0.0', 'node_modules', '@capacitor', 'app', 'package.json'), '{}')
    writeFile(join(workspaceRoot, 'node_modules', '.pnpm', '@capacitor+app@9.0.0', 'node_modules', '@capacitor', 'app', 'package.json'), '{}')

    await zipDirectory(projectRoot, zipPath, 'android', { android: { path: 'android' } })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(entry => entry.entryName)
    assert.ok(entries.includes('node_modules/@capacitor/app/android/build.gradle'), 'missing app-local @capacitor/app')
    assert.ok(!entries.includes('node_modules/@capacitor/app/android/ancestor-only.gradle'), 'ancestor version merged into resolved package')
    assert.equal(
      zip.readAsText('node_modules/@capacitor/app/android/build.gradle'),
      'def helper = new File(\'../node_modules/@capacitor/app/android/helper.txt\')\n',
      'new File in nested package script must keep the project-relative ../ prefix',
    )
  }
  finally {
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

await t('generated ios build zip rewrites extensionless text files (Podfile/Fastfile), skips extensionless binaries and public/ web assets, and uses STORE for media', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-ios-perf-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({
        name: 'perf-ios-app',
        dependencies: {
          '@capacitor/ios': '^8.0.0',
          '@capacitor/app': '^8.0.0',
          'my-unscoped-plugin': '^1.0.0',
        },
      }, null, 2),
    )
    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({ appId: 'com.example.perf', appName: 'Perf', webDir: 'dist', ios: { path: 'ios' } }, null, 2),
    )

    // Extensionless text files that MUST still be rewritten.
    writeFile(
      join(testRoot, 'ios', 'App', 'Podfile'),
      [
        "platform :ios, '15.0'",
        "pod 'CapacitorApp', :path => '..\\..\\node_modules\\.pnpm\\@capacitor+app@8.0.0\\node_modules\\@capacitor\\app'",
        "pod 'MyUnscopedPlugin', :path => '../../node_modules/my-unscoped-plugin'",
        '',
      ].join('\n'),
    )
    writeFile(
      join(testRoot, 'ios', 'App', 'fastlane', 'Fastfile'),
      "PLUGIN_DIR = '../../../node_modules/.pnpm/@capacitor+app@8.0.0/node_modules/@capacitor/app'\n",
    )

    // Extensionless binary (no dot anywhere in path) with invalid UTF-8 bytes AND a pnpm-like string.
    // Must NOT be decoded or rewritten!
    const extensionlessBinary = Buffer.concat([
      Buffer.from([0xCF, 0xFA, 0xED, 0xFE, 0xFF, 0x80, 0x00]),
      Buffer.from('node_modules/.pnpm/fake@1.0.0/node_modules/fake', 'ascii'),
      Buffer.from([0x00, 0xFE, 0xFF]),
    ])
    mkdirSync(join(testRoot, 'ios', 'App', 'App', 'Models'), { recursive: true })
    writeFileSync(join(testRoot, 'ios', 'App', 'App', 'Models', 'CoreMLWeights'), extensionlessBinary)

    // Binary plist with a pnpm-like string must stay byte-identical.
    const binaryPlist = Buffer.concat([
      Buffer.from('bplist00', 'ascii'),
      Buffer.from([0xFF, 0xFE]),
      Buffer.from('node_modules/.pnpm/fake@1.0.0/node_modules/fake', 'ascii'),
    ])
    writeFileSync(join(testRoot, 'ios', 'App', 'App', 'Binary.plist'), binaryPlist)

    // Copied web assets under ios/App/App/public/ must NOT be rewritten, and media uses STORE.
    const publicJsonContent = '{"note":"path: \\"C:\\\\Users\\\\dev\\" node_modules/.pnpm/x/node_modules/y"}\n'
    writeFile(join(testRoot, 'ios', 'App', 'App', 'public', 'data.json'), publicJsonContent)
    writeFile(join(testRoot, 'ios', 'App', 'App', 'public', 'node_modules', 'kept.txt'), 'nested-in-platform-dir\n')
    const pngBytes = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0x02, 0x03, 0x04])
    mkdirSync(join(testRoot, 'ios', 'App', 'App', 'public', 'assets'), { recursive: true })
    writeFileSync(join(testRoot, 'ios', 'App', 'App', 'public', 'assets', 'hero.png'), pngBytes)
    writeFile(join(testRoot, 'ios', 'App', 'App', 'AppDelegate.swift'), 'import UIKit\n// no rewrite needles\n')

    // Native + unrelated node_modules packages to verify identical inclusion when skipping root node_modules walk.
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'ios', 'package.json'), '{"name":"@capacitor/ios"}')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'ios', 'Capacitor', 'CAPBridge.swift'), '// cap\n')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'app', 'package.json'), '{"name":"@capacitor/app"}')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'app', 'CapacitorApp.podspec'), "Pod::Spec.new { |s| s.name = 'CapacitorApp' }\n")
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'app', 'ios', 'Plugin.swift'), '// app\n')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'app', 'node_modules', 'nested', 'index.js'), '// excluded\n')
    writeFile(join(testRoot, 'node_modules', 'my-unscoped-plugin', 'package.json'), '{"name":"my-unscoped-plugin"}')
    writeFile(join(testRoot, 'node_modules', 'my-unscoped-plugin', 'sub', 'MyUnscopedPlugin.podspec'), "Pod::Spec.new { |s| s.name = 'MyUnscopedPlugin' }\n")
    writeFile(join(testRoot, 'node_modules', 'my-unscoped-plugin', 'ios', 'MyPlugin.swift'), '// unscoped\n')
    writeFile(join(testRoot, 'node_modules', 'unrelated-pkg', 'index.js'), '// excluded\n')
    writeFile(join(testRoot, 'node_modules', '@unrelated', 'scoped-pkg', 'index.js'), '// excluded\n')

    await zipDirectory(testRoot, zipPath, 'ios', { ios: { path: 'ios' } })

    const zip = new AdmZip(zipPath)
    const entryNames = zip.getEntries().map(entry => entry.entryName).sort()

    // Exact expected file list: native plugins preserved, unrelated/nested node_modules excluded, platformDir node_modules kept.
    assert.deepEqual(entryNames, [
      'capacitor.config.json',
      'ios/App/App/AppDelegate.swift',
      'ios/App/App/Binary.plist',
      'ios/App/App/Models/CoreMLWeights',
      'ios/App/App/public/assets/hero.png',
      'ios/App/App/public/data.json',
      'ios/App/App/public/node_modules/kept.txt',
      'ios/App/Podfile',
      'ios/App/fastlane/Fastfile',
      'node_modules/@capacitor/app/CapacitorApp.podspec',
      'node_modules/@capacitor/app/ios/Plugin.swift',
      'node_modules/@capacitor/app/package.json',
      'node_modules/@capacitor/ios/Capacitor/CAPBridge.swift',
      'node_modules/@capacitor/ios/package.json',
      'node_modules/my-unscoped-plugin/ios/MyPlugin.swift',
      'node_modules/my-unscoped-plugin/package.json',
      'node_modules/my-unscoped-plugin/sub/MyUnscopedPlugin.podspec',
      'package.json',
    ])

    // Extensionless text files were rewritten.
    assert.equal(
      zip.readAsText('ios/App/Podfile'),
      [
        "platform :ios, '15.0'",
        "pod 'CapacitorApp', :path => '../../node_modules/@capacitor/app'",
        "pod 'MyUnscopedPlugin', :path => '../../node_modules/my-unscoped-plugin'",
        '',
      ].join('\n'),
    )
    assert.equal(
      zip.readAsText('ios/App/fastlane/Fastfile'),
      "PLUGIN_DIR = '../../../node_modules/@capacitor/app'\n",
    )

    // Extensionless binary, binary plist, and public/ web asset JSON were untouched byte-for-byte.
    assert.deepEqual(zip.getEntry('ios/App/App/Models/CoreMLWeights').getData(), extensionlessBinary)
    assert.deepEqual(zip.getEntry('ios/App/App/Binary.plist').getData(), binaryPlist)
    assert.equal(zip.readAsText('ios/App/App/public/data.json'), publicJsonContent)

    // Pre-compressed media uses STORE (method 0), text uses DEFLATE (method 8).
    assert.equal(zip.getEntry('ios/App/App/public/assets/hero.png').header.method, 0)
    assert.deepEqual(zip.getEntry('ios/App/App/public/assets/hero.png').getData(), pngBytes)
    assert.equal(zip.getEntry('ios/App/App/AppDelegate.swift').header.method, 8)

    // Verify with system `unzip -t` when available.
    const unzipCheck = spawnSync('unzip', ['-v'], { encoding: 'utf8' })
    if (unzipCheck.status === 0) {
      const res = spawnSync('unzip', ['-t', zipPath], { encoding: 'utf8' })
      assert.equal(res.status, 0, res.stderr || res.stdout)
    }
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated android build zip rewrites gradlew, preserves scoped/unscoped Cordova plugins, leaves extensionless binaries untouched, and uses STORE for jar/aar/png', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-android-perf-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({ name: 'perf-android-app', version: '1.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({ appId: 'com.example.perf', appName: 'Perf', webDir: 'dist', android: { path: 'android' } }, null, 2),
    )
    writeFile(
      join(testRoot, 'android', 'capacitor.settings.gradle'),
      "include ':capacitor-android'\nproject(':capacitor-android').projectDir = new File('../node_modules/@capacitor/android/capacitor')\n",
    )
    writeFile(
      join(testRoot, 'android', 'capacitor-cordova-android-plugins', 'build.gradle'),
      [
        'apply from: "../../node_modules/@scope/cordova-plugin-foo/extras.gradle"',
        'apply from: "../../node_modules/onesignal-cordova-plugin/build-extras.gradle"',
        '',
      ].join('\n'),
    )
    writeFile(
      join(testRoot, 'android', 'gradlew'),
      '#!/usr/bin/env sh\n# ref: ../node_modules/.bun/@capacitor+android@8.0.0+abc/node_modules/@capacitor/android\n',
    )

    const binaryWeights = Buffer.concat([
      Buffer.from([0xFF, 0xFE, 0x80, 0x00]),
      Buffer.from('node_modules/.bun/fake@1.0.0/node_modules/fake', 'ascii'),
    ])
    mkdirSync(join(testRoot, 'android', 'app', 'src', 'main', 'assets', 'ml'), { recursive: true })
    writeFileSync(join(testRoot, 'android', 'app', 'src', 'main', 'assets', 'ml', 'weights'), binaryWeights)

    const publicWebJson = '{"raw":"new File(\\"..\\\\node_modules\\\\fake\\")"}\n'
    writeFile(join(testRoot, 'android', 'app', 'src', 'main', 'assets', 'public', 'config.json'), publicWebJson)

    const jarBytes = Buffer.from([0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x01, 0x02])
    const aarBytes = Buffer.from([0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x03, 0x04])
    mkdirSync(join(testRoot, 'android', 'gradle', 'wrapper'), { recursive: true })
    mkdirSync(join(testRoot, 'android', 'app', 'libs'), { recursive: true })
    writeFileSync(join(testRoot, 'android', 'gradle', 'wrapper', 'gradle-wrapper.jar'), jarBytes)
    writeFileSync(join(testRoot, 'android', 'app', 'libs', 'vendor.aar'), aarBytes)

    // Native + Cordova + unrelated packages in node_modules.
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'package.json'), '{"name":"@capacitor/android"}')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'), '// cap\n')
    writeFile(join(testRoot, 'node_modules', '@scope', 'cordova-plugin-foo', 'package.json'), '{"name":"@scope/cordova-plugin-foo"}')
    writeFile(join(testRoot, 'node_modules', '@scope', 'cordova-plugin-foo', 'extras.gradle'), '// scoped extras\n')
    writeFile(join(testRoot, 'node_modules', '@scope', 'cordova-plugin-foo', 'node_modules', 'dep', 'index.js'), '// excluded\n')
    writeFile(join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'package.json'), '{"name":"onesignal-cordova-plugin"}')
    writeFile(join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'build-extras.gradle'), '// onesignal\n')
    writeFile(join(testRoot, 'node_modules', 'onesignal-cordova-plugin', 'node_modules', 'dep', 'index.js'), '// excluded\n')
    writeFile(join(testRoot, 'node_modules', 'unrelated', 'index.js'), '// excluded\n')

    await zipDirectory(testRoot, zipPath, 'android', { android: { path: 'android' } })

    const zip = new AdmZip(zipPath)
    const entryNames = zip.getEntries().map(entry => entry.entryName).sort()

    assert.deepEqual(entryNames, [
      'android/app/libs/vendor.aar',
      'android/app/src/main/assets/ml/weights',
      'android/app/src/main/assets/public/config.json',
      'android/capacitor-cordova-android-plugins/build.gradle',
      'android/capacitor.settings.gradle',
      'android/gradle/wrapper/gradle-wrapper.jar',
      'android/gradlew',
      'capacitor.config.json',
      'node_modules/@capacitor/android/capacitor/build.gradle',
      'node_modules/@capacitor/android/package.json',
      'node_modules/@scope/cordova-plugin-foo/extras.gradle',
      'node_modules/@scope/cordova-plugin-foo/package.json',
      'node_modules/onesignal-cordova-plugin/build-extras.gradle',
      'node_modules/onesignal-cordova-plugin/package.json',
      'package.json',
    ])

    assert.equal(
      zip.readAsText('android/gradlew'),
      '#!/usr/bin/env sh\n# ref: ../node_modules/@capacitor/android\n',
    )
    assert.deepEqual(zip.getEntry('android/app/src/main/assets/ml/weights').getData(), binaryWeights)
    assert.equal(zip.readAsText('android/app/src/main/assets/public/config.json'), publicWebJson)
    assert.equal(zip.getEntry('android/gradle/wrapper/gradle-wrapper.jar').header.method, 0)
    assert.equal(zip.getEntry('android/app/libs/vendor.aar').header.method, 0)
    assert.deepEqual(zip.getEntry('android/gradle/wrapper/gradle-wrapper.jar').getData(), jarBytes)
    assert.deepEqual(zip.getEntry('android/app/libs/vendor.aar').getData(), aarBytes)
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip preserves nested node_modules inside native plugin folders and their symlinks identically to main', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-nested-nm-'))
  const iosZipPath = join(testRoot, 'ios-build.zip')
  const androidZipPath = join(testRoot, 'android-build.zip')
  const extractDir = join(testRoot, 'extracted-ios')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({ name: 'nested-nm-app', version: '1.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({ appId: 'com.example.nested', appName: 'Nested', webDir: 'www' }, null, 2),
    )

    // iOS Podfile referencing foo plugin.
    writeFile(
      join(testRoot, 'ios', 'App', 'Podfile'),
      "platform :ios, '15.0'\npod 'Foo', :path => '../../node_modules/foo'\n",
    )
    // Android settings + Cordova build.gradle referencing foo and cordova-pkg.
    writeFile(
      join(testRoot, 'android', 'capacitor.settings.gradle'),
      [
        "include ':capacitor-android'",
        "include ':foo'",
        "project(':capacitor-android').projectDir = new File('../node_modules/@capacitor/android/capacitor')",
        "project(':foo').projectDir = new File('../node_modules/foo/android')",
        '',
      ].join('\n'),
    )
    writeFile(
      join(testRoot, 'android', 'capacitor-cordova-android-plugins', 'build.gradle'),
      'apply from: "../../node_modules/cordova-pkg/extras.gradle"\n',
    )

    // Native plugin `foo` with nested node_modules inside ios/, android/, and CocoaPods podspec.
    writeFile(join(testRoot, 'node_modules', 'foo', 'package.json'), '{"name":"foo"}')
    writeFile(join(testRoot, 'node_modules', 'foo', 'ios', 'node_modules', 'dep', 'x.h'), '// header\n')
    symlinkSync('node_modules/dep/x.h', join(testRoot, 'node_modules', 'foo', 'ios', 'link.h'))
    writeFile(join(testRoot, 'node_modules', 'foo', 'node_modules', 'bar', 'Bar.podspec'), "Pod::Spec.new { |s| s.name = 'Bar' }\n")
    writeFile(join(testRoot, 'node_modules', 'foo', 'node_modules', 'bar', 'ignored.js'), '// ignored\n')
    writeFile(join(testRoot, 'node_modules', 'foo', 'android', 'node_modules', 'dep', 'x.gradle'), '// nested gradle\n')

    // @capacitor/ios & @capacitor/android with nested node_modules.
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'ios', 'package.json'), '{"name":"@capacitor/ios"}')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'package.json'), '{"name":"@capacitor/android"}')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'android', 'node_modules', 'dep', 'i.js'), '// cap android nested\n')

    // Cordova plugin with both excluded top-level node_modules and included src/node_modules.
    writeFile(join(testRoot, 'node_modules', 'cordova-pkg', 'package.json'), '{"name":"cordova-pkg"}')
    writeFile(join(testRoot, 'node_modules', 'cordova-pkg', 'extras.gradle'), '// extras\n')
    writeFile(join(testRoot, 'node_modules', 'cordova-pkg', 'src', 'node_modules', 'd', 'a.gradle'), '// nested src gradle\n')
    writeFile(join(testRoot, 'node_modules', 'cordova-pkg', 'node_modules', 'bundled', 'index.js'), '// excluded\n')

    // Unrelated project-root package must still be skipped.
    writeFile(join(testRoot, 'node_modules', 'unrelated-pkg', 'index.js'), '// skipped\n')

    await zipDirectory(testRoot, iosZipPath, 'ios', { ios: { path: 'ios' } })
    const iosZip = new AdmZip(iosZipPath)
    const iosEntries = iosZip.getEntries().map(e => e.entryName).sort()

    assert.ok(iosEntries.includes('node_modules/foo/ios/node_modules/dep/x.h'), 'missing nested node_modules inside plugin ios/')
    assert.ok(iosEntries.includes('node_modules/foo/ios/link.h'), 'missing preserved symlink inside plugin ios/')
    assert.ok(iosEntries.includes('node_modules/foo/node_modules/bar/Bar.podspec'), 'missing nested CocoaPods podspec')
    assert.ok(!iosEntries.includes('node_modules/foo/node_modules/bar/ignored.js'), 'non-podspec file inside plugin node_modules should remain excluded')
    assert.ok(!iosEntries.includes('node_modules/unrelated-pkg/index.js'), 'unrelated project-root package must remain excluded')

    const unzipCheck = spawnSync('unzip', ['-v'], { encoding: 'utf8' })
    if (unzipCheck.status === 0) {
      mkdirSync(extractDir, { recursive: true })
      const res = spawnSync('unzip', ['-q', iosZipPath, '-d', extractDir], { encoding: 'utf8' })
      assert.equal(res.status, 0, res.stderr || res.stdout)
      const extractedLink = join(extractDir, 'node_modules', 'foo', 'ios', 'link.h')
      assert.ok(lstatSync(extractedLink).isSymbolicLink(), 'link.h should stay a symlink after extraction')
      assert.equal(readlinkSync(extractedLink), 'node_modules/dep/x.h')
      // Confirm symlink resolves (not dangling ENOENT).
      const resolvedTarget = join(extractDir, 'node_modules', 'foo', 'ios', 'node_modules', 'dep', 'x.h')
      assert.ok(lstatSync(resolvedTarget).isFile(), 'symlink target must exist after extraction')
    }

    await zipDirectory(testRoot, androidZipPath, 'android', { android: { path: 'android' } })
    const androidZip = new AdmZip(androidZipPath)
    const androidEntries = androidZip.getEntries().map(e => e.entryName).sort()

    assert.ok(androidEntries.includes('node_modules/foo/android/node_modules/dep/x.gradle'), 'missing nested node_modules inside plugin android/')
    assert.ok(androidEntries.includes('node_modules/cordova-pkg/src/node_modules/d/a.gradle'), 'missing nested src/node_modules inside Cordova plugin')
    assert.ok(!androidEntries.includes('node_modules/cordova-pkg/node_modules/bundled/index.js'), 'top-level Cordova plugin node_modules must remain excluded')
    assert.ok(androidEntries.includes('node_modules/@capacitor/android/node_modules/dep/i.js'), 'missing nested node_modules inside @capacitor/android')
    assert.ok(!androidEntries.includes('node_modules/unrelated-pkg/index.js'), 'unrelated project-root package must remain excluded')
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip rewrites arbitrary extensionless text files (prebuild, Snapfile, Dangerfile, >8KiB scripts) while skipping extensionless binaries with NUL bytes', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-extless-'))
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(testRoot, 'package.json'),
      JSON.stringify({ name: 'extless-app', version: '1.0.0' }, null, 2),
    )
    writeFile(
      join(testRoot, 'capacitor.config.json'),
      JSON.stringify({ appId: 'com.example.extless', appName: 'Extless', webDir: 'www', ios: { path: 'ios' } }, null, 2),
    )
    writeFile(
      join(testRoot, 'ios', 'App', 'Podfile'),
      "platform :ios, '15.0'\npod 'CapacitorApp', :path => '../../node_modules/@capacitor/app'\n",
    )

    // Extensionless text files not in any fixed filename allowlist.
    writeFile(
      join(testRoot, 'ios', 'App', 'scripts', 'prebuild'),
      '#!/usr/bin/env bash\nPLUGIN="../../../node_modules/.pnpm/@capacitor+app@8.0.0/node_modules/@capacitor/app"\n',
    )
    writeFile(
      join(testRoot, 'ios', 'App', 'fastlane', 'Snapfile'),
      'scheme_dir "../../../node_modules/.pnpm/@capacitor+app@8.0.0/node_modules/@capacitor/app"\n',
    )
    writeFile(
      join(testRoot, 'ios', 'App', 'Dangerfile'),
      'path = "../../node_modules/.bun/@capacitor+app@8.0.0+abc/node_modules/@capacitor/app"\n',
    )
    // Large extensionless text script (> 8 KiB) with rewrite target near the end.
    const largePadding = `${'# padding line for large build script\n'.repeat(300)}`
    writeFile(
      join(testRoot, 'ios', 'App', 'scripts', 'large_prebuild'),
      `#!/usr/bin/env bash\n${largePadding}PLUGIN="../../../node_modules/.pnpm/@capacitor+app@8.0.0/node_modules/@capacitor/app"\n`,
    )

    // Small extensionless binary (NUL byte in header + needle) must NOT be rewritten.
    const smallBinary = Buffer.concat([
      Buffer.from([0xCF, 0xFA, 0xED, 0xFE, 0x00, 0xFF, 0x80]),
      Buffer.from('node_modules/.pnpm/fake@1.0.0/node_modules/fake', 'ascii'),
    ])
    mkdirSync(join(testRoot, 'ios', 'App', 'Binaries'), { recursive: true })
    writeFileSync(join(testRoot, 'ios', 'App', 'Binaries', 'SmallMachO'), smallBinary)

    // Large extensionless binary (> 8 KiB, NUL byte in header + needle) must NOT be rewritten.
    const largeHeaderBinary = Buffer.concat([
      Buffer.from([0x7F, 0x45, 0x4C, 0x46, 0x00, 0xFF, 0xFE]),
      Buffer.alloc(16384, 0x41),
      Buffer.from('node_modules/.pnpm/fake@1.0.0/node_modules/fake', 'ascii'),
    ])
    writeFileSync(join(testRoot, 'ios', 'App', 'Binaries', 'LargeELF'), largeHeaderBinary)

    // Large extensionless binary whose NUL byte only appears after the first 8 KiB.
    const lateNulBinary = Buffer.concat([
      Buffer.alloc(9000, 0x41),
      Buffer.from([0x00, 0xFF, 0xFE]),
      Buffer.from('node_modules/.pnpm/fake@1.0.0/node_modules/fake', 'ascii'),
    ])
    writeFileSync(join(testRoot, 'ios', 'App', 'Binaries', 'LateNulPayload'), lateNulBinary)

    writeFile(join(testRoot, 'node_modules', '@capacitor', 'ios', 'package.json'), '{"name":"@capacitor/ios"}')
    writeFile(join(testRoot, 'node_modules', '@capacitor', 'app', 'package.json'), '{"name":"@capacitor/app"}')

    await zipDirectory(testRoot, zipPath, 'ios', { ios: { path: 'ios' } })

    const zip = new AdmZip(zipPath)
    assert.equal(
      zip.readAsText('ios/App/scripts/prebuild'),
      '#!/usr/bin/env bash\nPLUGIN="../../../node_modules/@capacitor/app"\n',
    )
    assert.equal(
      zip.readAsText('ios/App/fastlane/Snapfile'),
      'scheme_dir "../../../node_modules/@capacitor/app"\n',
    )
    assert.equal(
      zip.readAsText('ios/App/Dangerfile'),
      'path = "../../node_modules/@capacitor/app"\n',
    )
    assert.equal(
      zip.readAsText('ios/App/scripts/large_prebuild'),
      `#!/usr/bin/env bash\n${largePadding}PLUGIN="../../../node_modules/@capacitor/app"\n`,
    )
    assert.deepEqual(zip.getEntry('ios/App/Binaries/SmallMachO').getData(), smallBinary)
    assert.deepEqual(zip.getEntry('ios/App/Binaries/LargeELF').getData(), largeHeaderBinary)
    assert.deepEqual(zip.getEntry('ios/App/Binaries/LateNulPayload').getData(), lateNulBinary)
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

await t('generated build zip gives explicit --node-modules precedence over project-local node_modules', async () => {
  const testRoot = mkdtempSync(join(tmpdir(), 'capgo-build-zip-nm-precedence-'))
  const projectRoot = join(testRoot, 'app')
  const explicitNodeModules = join(testRoot, 'explicit-nm')
  const zipPath = join(testRoot, 'build.zip')

  try {
    writeFile(
      join(projectRoot, 'package.json'),
      JSON.stringify({ name: 'precedence-app', version: '1.0.0' }, null, 2),
    )
    writeFile(
      join(projectRoot, 'capacitor.config.json'),
      JSON.stringify({ appId: 'com.example.precedence', appName: 'Precedence', webDir: 'www', ios: { path: 'ios' } }, null, 2),
    )
    writeFile(
      join(projectRoot, 'ios', 'App', 'Podfile'),
      "platform :ios, '15.0'\npod 'CapacitorApp', :path => '../../node_modules/@capacitor/app'\n",
    )

    // Project-local node_modules has v1 of @capacitor/app plus a local-only file.
    writeFile(join(projectRoot, 'node_modules', '@capacitor', 'ios', 'package.json'), '{"name":"@capacitor/ios","version":"1.0.0"}')
    writeFile(join(projectRoot, 'node_modules', '@capacitor', 'app', 'package.json'), '{"name":"@capacitor/app","version":"1.0.0"}')
    writeFile(join(projectRoot, 'node_modules', '@capacitor', 'app', 'ios', 'LocalOnly.swift'), '// local v1\n')

    // Explicit --node-modules has v2 of @capacitor/app (no @capacitor/ios, which falls back to project-local).
    writeFile(join(explicitNodeModules, '@capacitor', 'app', 'package.json'), '{"name":"@capacitor/app","version":"2.0.0"}')
    writeFile(join(explicitNodeModules, '@capacitor', 'app', 'ios', 'ExplicitOnly.swift'), '// explicit v2\n')

    await zipDirectory(projectRoot, zipPath, 'ios', { ios: { path: 'ios' } }, {
      nodeModules: explicitNodeModules,
    })

    const zip = new AdmZip(zipPath)
    const entries = zip.getEntries().map(e => e.entryName).sort()

    assert.equal(JSON.parse(zip.readAsText('node_modules/@capacitor/app/package.json')).version, '2.0.0')
    assert.ok(entries.includes('node_modules/@capacitor/app/ios/ExplicitOnly.swift'), 'expected file from explicit --node-modules')
    assert.ok(!entries.includes('node_modules/@capacitor/app/ios/LocalOnly.swift'), 'project-local files must not merge when explicit --node-modules supplies the package')
    assert.ok(entries.includes('node_modules/@capacitor/ios/package.json'), 'packages absent from explicit --node-modules still resolve from project-local node_modules')
  }
  finally {
    rmSync(testRoot, { recursive: true, force: true })
  }
})

process.stdout.write('OK\n')
