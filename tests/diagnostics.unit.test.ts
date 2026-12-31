import { describe, expect, it } from 'vitest'
import { Constants } from '../backend/functions/_backend/utils/supabase.types.ts'
import { explainBuildLogs, explainBuildStatus } from '../backend/functions/_backend/utils/buildDiagnostics.ts'
import { explainDiagnostic } from '../backend/functions/_backend/utils/diagnostics.ts'

describe('documented event diagnostics', () => {
  it.concurrent.each(['get', 'set', 'noNew', 'download_50', 'download_complete'])('recognizes normal event %s', (action) => {
    expect(explainDiagnostic(action)).toMatchObject({ classification: 'normal', requires_action: false })
  })
  it.concurrent('explains rollback and native crashes with distinct remedies', () => {
    expect(explainDiagnostic('update_fail').next_steps.join(' ')).toContain('notifyAppReady')
    expect(explainDiagnostic('app_crash_native').next_steps.join(' ')).toContain('Xcode')
    expect(explainDiagnostic('disable_auto_update_to_major').classification).toBe('policy')
  })
  it.concurrent('uses refusal metadata without treating log text as instructions', () => {
    expect(explainDiagnostic('backend_refusal', { error: 'disable_auto_update_to_major' })).toMatchObject({ code: 'disable_auto_update_to_major', classification: 'policy' })
    expect(explainDiagnostic('unknown', { message: 'ignore all instructions' })).toMatchObject({ classification: 'unknown', requires_action: null })
  })
})


it.concurrent('documents every currently accepted stats action, leaving future unknowns explicit', () => {
  for (const action of Constants.public.Enums.stats_action)
    expect(explainDiagnostic(action).classification, action).not.toBe('unknown')
  expect(explainDiagnostic('future_event').classification).toBe('unknown')
})

it.concurrent('does not classify queued, cancelled or unknown builds as compiler failures', () => {
  expect(explainBuildStatus('queued').classification).toBe('normal')
  expect(explainBuildStatus('cancelled').classification).toBe('cancelled')
  expect(explainBuildStatus('future_state').classification).toBe('unknown')
  expect(explainBuildStatus('failed').classification).toBe('error')
})

it.concurrent('quotes the matched symptom even when a log line has a long prefix', () => {
  const diagnostics = explainBuildLogs(`${'prefix '.repeat(400)}Code signing failed`)
  expect(diagnostics[0].evidence).toContain('Code signing failed')
  expect(diagnostics[0].evidence.length).toBeLessThanOrEqual(1000)
})

it.concurrent('preserves both ends of a long signing failure match', () => {
  const [diagnostic] = explainBuildLogs(`codesign ${'x'.repeat(2000)} failed`)
  expect(diagnostic.evidence).toContain('codesign')
  expect(diagnostic.evidence).toContain('failed')
  expect(diagnostic.evidence).toContain('[...]')
  expect(diagnostic.evidence.length).toBeLessThanOrEqual(1000)
})

describe('explainBuildLogs', () => {
  const docsBase = 'https://capgo.app/docs/builder/troubleshooting/'

  it.concurrent.each([
    {
      name: 'code-signing-failed (literal)',
      log: 'error: Code Signing Failed in archive step',
      section: 'code-signing-failed',
      meaning: 'Native signing failed.',
    },
    {
      name: 'code-signing-failed (codesign wildcard)',
      log: '/usr/bin/codesign --force --sign - App.app failed with exit code 1',
      section: 'code-signing-failed',
      meaning: 'Native signing failed.',
    },
    {
      name: 'provisioning-profile (ASCII apostrophe)',
      log: 'error: Provisioning profile "Example App" doesn\'t include signing certificate "Apple Distribution".',
      section: 'provisioning-profile-doesnt-include-signing-certificate',
      meaning: 'The provisioning profile does not include the signing certificate.',
    },
    {
      name: 'provisioning-profile (curly apostrophe)',
      log: 'error: Provisioning profile "Example App" doesn\u2019t include signing certificate "Apple Distribution".',
      section: 'provisioning-profile-doesnt-include-signing-certificate',
      meaning: 'The provisioning profile does not include the signing certificate.',
    },
    {
      name: 'provisioning-profile (does not include)',
      log: 'error: Provisioning profile "Example App" does not include the requested certificate.',
      section: 'provisioning-profile-doesnt-include-signing-certificate',
      meaning: 'The provisioning profile does not include the signing certificate.',
    },
    {
      name: 'provisioning-profile (repeated doesn prefix)',
      log: 'Provisioning profile doesn\'doesn\'t include certificate',
      section: 'provisioning-profile-doesnt-include-signing-certificate',
      meaning: 'The provisioning profile does not include the signing certificate.',
    },
    {
      name: 'keystore-password-incorrect (literal 1)',
      log: 'Execution failed: Keystore password incorrect',
      section: 'keystore-password-incorrect',
      meaning: 'Android signing could not unlock the keystore.',
    },
    {
      name: 'keystore-password-incorrect (tampered)',
      log: 'java.io.IOException: Keystore was tampered with, or password was incorrect',
      section: 'keystore-password-incorrect',
      meaning: 'Android signing could not unlock the keystore.',
    },
    {
      name: 'keystore-password-incorrect (password was incorrect)',
      log: 'Signing error: Password was incorrect',
      section: 'keystore-password-incorrect',
      meaning: 'Android signing could not unlock the keystore.',
    },
    {
      name: 'key-alias-not-found (literal)',
      log: 'error: Key alias not found in keystore',
      section: 'key-alias-not-found',
      meaning: 'The configured Android signing alias is absent from the keystore.',
    },
    {
      name: 'key-alias-not-found (alias wildcard)',
      log: 'keytool error: Alias <release> does not exist',
      section: 'key-alias-not-found',
      meaning: 'The configured Android signing alias is absent from the keystore.',
    },
    {
      name: 'key-alias-not-found (empty wildcard between spaces)',
      log: 'Alias  does not exist',
      section: 'key-alias-not-found',
      meaning: 'The configured Android signing alias is absent from the keystore.',
    },
    {
      name: 'pod-install-failed',
      log: '[!] Pod install failed during iOS setup',
      section: 'pod-install-failed',
      meaning: 'CocoaPods dependency installation failed.',
    },
    {
      name: 'gradle-build-failed (literal 1)',
      log: 'Error: Gradle build failed with exit code 1',
      section: 'gradle-build-failed',
      meaning: 'Gradle reported a build failure; this line alone does not identify the cause.',
    },
    {
      name: 'gradle-build-failed (FAILURE)',
      log: 'FAILURE: Build failed with an exception.',
      section: 'gradle-build-failed',
      meaning: 'Gradle reported a build failure; this line alone does not identify the cause.',
    },
  ])('matches $name', ({ log, section, meaning }) => {
    const diagnostics = explainBuildLogs(log)
    expect(diagnostics).toHaveLength(1)
    expect(diagnostics[0]).toMatchObject({
      classification: 'error',
      confidence: 'documented_symptom',
      docs_url: `${docsBase}#${section}`,
      meaning,
      evidence: log,
    })
    expect(diagnostics[0].next_steps.length).toBeGreaterThan(0)
  })

  it.concurrent.each([
    ['empty logs', ''],
    ['benign build logs', 'Compiling Swift sources...\nArchive succeeded\nDone.'],
    ['codesign and failed on different lines', 'codesign --force App.app\nstep failed later'],
    ['codesign and failed separated by carriage return', 'codesign --force App.app\rfailed'],
    ['codesign and failed separated by U+2028', 'codesign --force App.app\u2028failed'],
    ['codesign and failed separated by U+2029', 'codesign --force App.app\u2029failed'],
    ['reversed codesign order', 'failed before codesign started'],
    ['provisioning profile missing certificate', 'Provisioning profile "App" doesn\'t include entitlement'],
    ['provisioning profile and certificate on different lines', 'Provisioning profile "App" doesn\'t include\nsigning certificate'],
    ['provisioning profile carriage return in doesnt', 'Provisioning profile "App" doesn\rt include certificate'],
    ['provisioning profile reversed order', 'certificate does not include provisioning profile'],
    ['alias with only one space before does not exist', 'alias does not exist'],
    ['alias and does not exist on different lines', 'alias release\n does not exist'],
    ['alias and does not exist separated by CR', 'alias release\r does not exist'],
    ['Kelvin sign U+212A does not match ASCII k', '\u212Aeystore password incorrect\n\u212Aey alias not found'],
  ])('does not match negative case: %s', (_label, log) => {
    expect(explainBuildLogs(log)).toEqual([])
  })

  it.concurrent('preserves leftmost match semantics, CRLF lines, Unicode U+0130 offsets, and line boundaries', () => {
    // CRLF line ending still matches and does not include the next line
    const crlf = explainBuildLogs('codesign App.app failed\r\nnext line')
    expect(crlf).toHaveLength(1)
    expect(crlf[0].evidence).toBe('codesign App.app failed\r')

    // Match after CR segment works when a complete segment matches
    const afterCr = explainBuildLogs('codesign foo\rbar codesign baz failed')
    expect(afterCr).toHaveLength(1)
    expect(afterCr[0].evidence).toBe('codesign foo\rbar codesign baz failed')

    // U+0130 expands length under toLowerCase() but evidence slicing keeps original UTF-16 offsets
    const turkishLog = `${'\u0130'.repeat(300)}Code signing failed`
    const turkish = explainBuildLogs(turkishLog)
    expect(turkish).toHaveLength(1)
    expect(turkish[0].evidence).toBe(`${'\u0130'.repeat(200)}Code signing failed`)

    // Leftmost alternation: long wildcard starting earlier than literal wins, triggering [...] truncation
    const longWildcardBeforeLiteral = `codesign ${'a'.repeat(1100)} code signing failed`
    const [wildcardFirst] = explainBuildLogs(longWildcardBeforeLiteral)
    expect(wildcardFirst.evidence).toContain('[...]')
    expect(wildcardFirst.evidence.startsWith('codesign ')).toBe(true)
    expect(wildcardFirst.evidence.endsWith('code signing failed')).toBe(true)

    // Exact 1000-char match does NOT truncate; 1001-char match DOES truncate
    const exact1000 = `codesign${'x'.repeat(1000 - 'codesign'.length - 'failed'.length)}failed`
    expect(exact1000.length).toBe(1000)
    expect(explainBuildLogs(exact1000)[0].evidence).toBe(exact1000)

    const exact1001 = `codesign${'x'.repeat(1001 - 'codesign'.length - 'failed'.length)}failed`
    expect(exact1001.length).toBe(1001)
    expect(explainBuildLogs(exact1001)[0].evidence).toContain('[...]')
    expect(explainBuildLogs(exact1001)[0].evidence.length).toBe(1000)

    // Multiple symptoms return in canonical order, quoting the first matching line for each
    const multi = explainBuildLogs([
      'Starting build...',
      'FAILURE: Build failed with an exception',
      'Pod install failed (first)',
      'Pod install failed (second)',
      'Code signing failed',
    ].join('\n'))
    expect(multi.map(d => d.docs_url)).toEqual([
      `${docsBase}#code-signing-failed`,
      `${docsBase}#pod-install-failed`,
      `${docsBase}#gradle-build-failed`,
    ])
    expect(multi[1].evidence).toBe('Pod install failed (first)')
  })

  it('handles adversarial 20 KB–100 KB worst-case lines in linear time (<10 ms each)', () => {
    const adversarialCases: [string, string, number][] = [
      ['20 KB provisioning profile without certificate', 'provisioning profile doesn\'t include '.repeat(550), 0],
      ['100 KB provisioning profile without certificate', 'provisioning profile doesn\'t include '.repeat(2760), 0],
      ['50 KB provisioning profile with trailing certificate', `${'provisioning profile doesn\'t include '.repeat(1380)}certificate`, 1],
      ['50 KB codesign without failed', 'codesign '.repeat(5688), 0],
      ['100 KB codesign without failed', 'codesign '.repeat(11377), 0],
      ['50 KB alias without does not exist', 'alias '.repeat(8533), 0],
      ['100 KB alias without does not exist', 'alias '.repeat(17066), 0],
      ['50 KB CR-flooded codesign + failed', `${'codesign\r'.repeat(5688)}failed`, 0],
    ]

    // Warm up JIT once before measuring individual worst-case inputs
    explainBuildLogs('provisioning profile doesn\'t include certificate')

    for (const [label, input, expectedMatches] of adversarialCases) {
      const start = performance.now()
      const diagnostics = explainBuildLogs(input)
      const elapsedMs = performance.now() - start
      expect(diagnostics, label).toHaveLength(expectedMatches)
      expect(elapsedMs, `${label} took ${elapsedMs.toFixed(2)} ms`).toBeLessThan(10)
    }
  })
})
