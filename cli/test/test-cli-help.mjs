#!/usr/bin/env node

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

const cliDir = new URL('..', import.meta.url)

function getHelp(...command) {
  const result = spawnSync(process.execPath, ['dist/index.js', ...command, '--help'], {
    cwd: cliDir,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

const rootHelp = getHelp()
assert.match(rootHelp, /^Usage: capgo \[options\] \[command\]/)
assert.match(rootHelp, /init\|i \[options\] \[apikey\] \[appId\]\s+🚀 Initialize a new app in Capgo Cloud/)
assert.doesNotMatch(rootHelp, /Capgo bundles are web assets/)
// Each top-level command shows only the first line of its description, so the
// list scales with the number of commands instead of a fixed line budget.
const rootCommands = rootHelp.split('\nCommands:\n')[1]?.trimEnd() ?? ''
const rootCommandEntries = rootCommands.split('\n').filter(line => /^ {2}\S/.test(line))
assert.ok(rootCommandEntries.length > 10, 'top-level help should list the commands')
assert.doesNotMatch(rootCommands, /\n\s*\n/, 'top-level command descriptions should not span paragraphs')
assert.ok(rootCommands.split('\n').length <= rootCommandEntries.length * 4, 'top-level command descriptions should stay one short line each')
for (const entry of rootCommandEntries) {
  // Usage term, then at least two spaces, then a non-empty first description line.
  assert.match(entry, /^ {2}\S.*?\s{2,}\S/, `top-level command should show a description: ${entry.trim()}`)
}

const initHelp = getHelp('init')
assert.match(initHelp, /^Usage: capgo init\|i \[options\] \[apikey\] \[appId\]/)
assert.match(initHelp, /Capgo bundles are web assets/)

const buildHelp = getHelp('build')
assert.match(buildHelp, /Build native iOS and Android apps with Capgo Cloud\./)
assert.match(buildHelp, /generally available for production iOS and Android releases/)
assert.doesNotMatch(buildHelp, /limited beta/i)
assert.match(buildHelp, /https:\/\/capgo.app\/builder-data\//)
assert.match(buildHelp, /Quick start:/)
assert.match(buildHelp, /needed \[options\] \[appId\]\s+Check whether a native build is required/)
assert.match(buildHelp, /request \[options\] \[appId\]\s+Request a native build from Capgo Cloud/)
assert.match(buildHelp, /ios\s+Local iOS re-sign and USB\/Wi-Fi install/)
assert.match(buildHelp, /credentials\s+Manage locally saved build credentials/)
assert.doesNotMatch(buildHelp, /SECURITY GUARANTEE|CAPTURE THE OUTPUT|The project is zipped/)
assert.ok(buildHelp.trimEnd().split('\n').length < 40, 'build help should remain compact')

const buildIosHelp = getHelp('build', 'ios')
assert.match(buildIosHelp, /install \[options\] \[ipaPath\]/)
assert.match(buildIosHelp, /resign \[options\] <ipaPath>/)
assert.match(buildIosHelp, /devices \[options\]/)
assert.match(buildIosHelp, /refresh \[options\]/)

const credentialsHelp = getHelp('build', 'credentials')
assert.match(credentialsHelp, /Credentials are stored in ~\/\.capgo-credentials\/credentials\.json globally/)
assert.match(credentialsHelp, /ios-provisioning \[options\]\s+Set up profiles for every signable iOS target/)
assert.match(credentialsHelp, /save \[options\]\s+Save iOS or Android build credentials/)
assert.match(credentialsHelp, /export \[options\] <variable>\s+Export one saved credential value/)
assert.match(credentialsHelp, /remote-setup \[options\] \[appId\]\s+Set up signing using saved Capgo keys/)
assert.doesNotMatch(credentialsHelp, /Opens a native window|Reuses an eligible saved wildcard profile|iOS Example/)
assert.ok(credentialsHelp.trimEnd().split('\n').length < 45, 'credentials help should remain compact')

const requestHelp = getHelp('build', 'request')
for (const heading of [
  'General options:',
  'iOS options:',
  'Android options:',
  'Store options:',
  'Output and version options:',
  'Prescan and diagnostics options:',
  'Capgo options:',
]) {
  assert.match(requestHelp, new RegExp(heading))
}

const saveHelp = getHelp('build', 'credentials', 'save')
const updateHelp = getHelp('build', 'credentials', 'update')
for (const help of [saveHelp, updateHelp]) {
  assert.match(help, /General options:/)
  assert.match(help, /iOS options:/)
  assert.match(help, /Android options:/)
  assert.match(help, /Build defaults:/)
}

for (const help of [buildHelp, credentialsHelp, requestHelp, saveHelp, updateHelp]) {
  assert.doesNotMatch(help, /npx @capgo\/cli(?!@latest)/)
}

const bundleUploadHelp = getHelp('bundle', 'upload')
assert.match(bundleUploadHelp, /--mode <framework>/)
assert.match(bundleUploadHelp, /cordova/)
assert.match(bundleUploadHelp, /--delta-upload-concurrency <count>/)
assert.match(bundleUploadHelp, /default: 50/)

const invalidDeltaUploadConcurrency = spawnSync(process.execPath, [
  'dist/index.js',
  'bundle',
  'upload',
  'com.example.app',
  '--delta-upload-concurrency',
  '0',
], {
  cwd: cliDir,
  encoding: 'utf8',
})
assert.notEqual(invalidDeltaUploadConcurrency.status, 0)
assert.match(`${invalidDeltaUploadConcurrency.stdout}${invalidDeltaUploadConcurrency.stderr}`, /must be an integer between 1 and 500/)

console.log('✅ CLI help readability checks passed')
