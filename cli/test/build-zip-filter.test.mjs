import * as fs from 'node:fs'
import { lstatSync, mkdtempSync, mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, posix } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import AdmZip from 'adm-zip'

import { zipDirectory } from '../src/build/request.ts'
import { test as t } from 'bun:test'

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

t('generated build zip includes @capacitor plugin package.json for CocoaPods path resolution', async () => {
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

t('generated build zip rewrites bun isolated-store paths to flat node_modules (ios Package.swift)', async () => {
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

t('generated build zip preserves internal XCFramework symlinks while following package-level symlinks', async () => {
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

t('generated android build zip keeps single-level settings.gradle paths (regression)', async () => {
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

t('generated android build zip ignores gradle includes that escape node_modules via ..', async () => {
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
