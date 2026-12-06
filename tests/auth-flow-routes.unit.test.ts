import { describe, expect, it } from 'vitest'
import { isAuthFlowPath } from '../src/utils/authFlowRoutes'

describe('isAuthFlowPath', () => {
  it.each([
    '/login',
    '/login-cli',
    '/login-cli/',
    '/oauth/authorize',
    '/agent/claim',
    '/connect',
    '/mcp',
    '/register',
    '/sso-callback',
    '/confirm-signup',
    '/CONNECT',
    '/OAuth/Authorize',
    '/accountdisabled',
  ])('treats %s as a sign-in or authorization page', (path) => {
    expect(isAuthFlowPath(path)).toBe(true)
  })

  it.each([
    '/',
    '/dashboard',
    '/apps',
    '/login-history',
    '/connections',
    '/mcp-settings',
    '/settings/account',
    '/app/com.demo.app',
  ])('leaves %s to the regular prompts', (path) => {
    expect(isAuthFlowPath(path)).toBe(false)
  })
})
