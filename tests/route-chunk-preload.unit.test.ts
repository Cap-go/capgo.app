import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectChunkImportClosure } from '../scripts/console-route-patterns'
import { isAgentClaimPath as cliIsAgentClaimPath, isCliLoginPath as cliIsCliLoginPath, isMcpAuthorizePath as cliIsMcpAuthorizePath } from '../src/services/cliLogin'
import { isAgentClaimPath, isCliLoginPath, isMcpAuthorizePath } from '../src/services/cliLoginPaths'
import { shouldKeepMobileVibeOnboardingOnAppPage as fullShouldKeepMobileVibeOnboarding } from '../src/utils/mobileOnboarding'
import { shouldKeepMobileVibeOnboardingOnAppPage } from '../src/utils/mobileOnboardingGuard'

describe('routeChunkPreloadPlugin transitive entry closure', () => {
  it.concurrent('excludes multi-hop entry imports and handles cycles safely', () => {
    const importsByFile = new Map<string, string[]>([
      ['assets/index.js', ['assets/app.js']],
      ['assets/app.js', ['assets/vue.js', 'assets/pinia.js', 'assets/messages-en.js']],
      ['assets/vue.js', ['assets/shared.js']],
      ['assets/shared.js', ['assets/vue.js']], // cycle
      ['assets/layout-default.js', ['assets/vue.js', 'assets/sidebar.js']],
      ['assets/sidebar.js', ['assets/pinia.js', 'assets/cicd-state.js']],
      ['assets/page-dashboard.js', ['assets/layout-default.js', 'assets/messages-en.js', 'assets/dashboard-chart.js']],
      ['assets/dashboard-chart.js', ['assets/shared.js']],
    ])

    const entryFiles = new Set(collectChunkImportClosure(['assets/index.js'], importsByFile))
    expect([...entryFiles].sort()).toEqual([
      'assets/app.js',
      'assets/index.js',
      'assets/messages-en.js',
      'assets/pinia.js',
      'assets/shared.js',
      'assets/vue.js',
    ])

    const layoutClosure = collectChunkImportClosure(['assets/layout-default.js'], importsByFile, entryFiles)
    expect(layoutClosure.sort()).toEqual([
      'assets/cicd-state.js',
      'assets/layout-default.js',
      'assets/sidebar.js',
    ])

    const pageClosure = collectChunkImportClosure(['assets/page-dashboard.js'], importsByFile, entryFiles)
    expect(pageClosure.sort()).toEqual([
      'assets/cicd-state.js',
      'assets/dashboard-chart.js',
      'assets/layout-default.js',
      'assets/page-dashboard.js',
      'assets/sidebar.js',
    ])
    for (const file of pageClosure)
      expect(entryFiles.has(file)).toBe(false)
  })
})

describe('leaf auth and entry chunk import hygiene', () => {
  it.concurrent('exports pure CLI/MCP/agent path predicates from a leaf module and re-exports them from cliLogin', () => {
    expect(isCliLoginPath('/login-cli')).toBe(true)
    expect(isCliLoginPath('/login-cli///')).toBe(true)
    expect(isCliLoginPath('/login')).toBe(false)
    expect(isMcpAuthorizePath('/oauth/authorize')).toBe(true)
    expect(isMcpAuthorizePath('/oauth/authorize/')).toBe(true)
    expect(isMcpAuthorizePath('/oauth')).toBe(false)
    expect(isAgentClaimPath('/agent/claim')).toBe(true)
    expect(isAgentClaimPath('/agent/claim/')).toBe(true)
    expect(isAgentClaimPath('/agent')).toBe(false)

    expect(cliIsCliLoginPath).toBe(isCliLoginPath)
    expect(cliIsMcpAuthorizePath).toBe(isMcpAuthorizePath)
    expect(cliIsAgentClaimPath).toBe(isAgentClaimPath)
  })

  it.concurrent('exports shouldKeepMobileVibeOnboardingOnAppPage from a leaf module and re-exports it from mobileOnboarding', () => {
    expect(shouldKeepMobileVibeOnboardingOnAppPage({ mobile_path: 'vibe_coded' }, '/onboarding/app')).toBe(true)
    expect(shouldKeepMobileVibeOnboardingOnAppPage({ mobile_path: 'vibe_coded', mobile_path_completed_at: '   ' }, '/onboarding/app')).toBe(true)
    expect(shouldKeepMobileVibeOnboardingOnAppPage({ mobile_path: 'vibe_coded', mobile_path_completed_at: '2026-12-30T00:00:00Z' }, '/onboarding/app')).toBe(false)
    expect(shouldKeepMobileVibeOnboardingOnAppPage({ mobile_path: 'vibe_coded' }, '/dashboard')).toBe(false)
    expect(shouldKeepMobileVibeOnboardingOnAppPage({ mobile_path: 'this_phone' }, '/onboarding/app')).toBe(false)
    expect(shouldKeepMobileVibeOnboardingOnAppPage(null, '/onboarding/app')).toBe(false)
    expect(shouldKeepMobileVibeOnboardingOnAppPage([], '/onboarding/app')).toBe(false)
    expect(fullShouldKeepMobileVibeOnboarding).toBe(shouldKeepMobileVibeOnboardingOnAppPage)
  })

  it.concurrent('keeps heavy modules out of static entry/leaf import graphs', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..')
    const authSource = readFileSync(path.join(repoRoot, 'src/modules/auth.ts'), 'utf8')
    const mainSource = readFileSync(path.join(repoRoot, 'src/main.ts'), 'utf8')
    const cicdStateSource = readFileSync(path.join(repoRoot, 'src/utils/cicdSetupState.ts'), 'utf8')
    const advisorySource = readFileSync(path.join(repoRoot, 'src/utils/securityAdvisoryMarkdown.ts'), 'utf8')

    expect(authSource).not.toMatch(/from\s+['"]~\/services\/cliLogin['"]/)
    expect(authSource).not.toMatch(/from\s+['"]~\/utils\/mobileOnboarding['"]/)
    expect(mainSource).not.toMatch(/from\s+['"]~\/services\/deepLinks['"]/)
    expect(cicdStateSource).not.toMatch(/from\s+['"]~\/utils\/cicdSetupGuide['"]/)
    expect(advisorySource).not.toMatch(/from\s+['"]~\/utils\/sanitize['"]/)
  })
})
