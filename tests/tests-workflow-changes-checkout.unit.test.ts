import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface WorkflowStep {
  if?: string
  name?: string
  uses?: string
  with?: Record<string, unknown>
}

interface WorkflowDoc {
  jobs?: {
    changes?: {
      steps?: WorkflowStep[]
    }
  }
}

describe('tests.yml changes job sparse checkout', () => {
  it('uses depth-2 sparse checkout for same-repo PRs covering all fingerprint manifests and keeps full checkout for other events', () => {
    const workflowSource = readFileSync('.github/workflows/tests.yml', 'utf8')
    const workflow = parse(workflowSource) as WorkflowDoc
    const steps = workflow.jobs?.changes?.steps ?? []

    const prCheckout = steps.find(step => step.name === 'Checkout repository (PR fingerprint)')
    const fullCheckout = steps.find(step => step.name === 'Checkout repository')
    const fingerprintStep = steps.find(step => step.name === 'Fingerprint tested source for release reuse')

    expect(prCheckout).toBeDefined()
    expect(fullCheckout).toBeDefined()
    expect(fingerprintStep).toBeDefined()

    // PR sparse checkout condition must match the fingerprint step's same-repo PR guard
    expect(prCheckout?.if).toBe(fingerprintStep?.if)
    expect(prCheckout?.uses).toBe('actions/checkout@v6')
    expect(prCheckout?.with?.['fetch-depth']).toBe(2)
    expect(prCheckout?.with?.filter).toBe('blob:none')
    expect(prCheckout?.with?.['sparse-checkout-cone-mode']).toBe(false)

    // Full checkout must be mutually exclusive with the PR sparse checkout and avoid YAML tag syntax
    expect(fullCheckout?.if).toContain('(github.event_name != \'pull_request\' || github.event.pull_request.head.repo.full_name != github.repository)')
    expect(fullCheckout?.if?.startsWith('!')).toBe(false)
    expect(fullCheckout?.with?.['fetch-depth']).toBe(0)
    expect(fullCheckout?.with?.filter).toBe('blob:none')

    // Every versioned manifest in release-test-fingerprint.ts + the script itself must be in sparse-checkout
    const sparsePaths = String(prCheckout?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)

    const fingerprintSource = readFileSync('scripts/release-test-fingerprint.ts', 'utf8')
    const manifestsMatch = fingerprintSource.match(/const VERSIONED_MANIFESTS = new Set\(\[([\s\S]*?)\]\)/)
    expect(manifestsMatch).not.toBeNull()
    const manifests = [...manifestsMatch![1]!.matchAll(/'([^']+)'/g)].map(match => match[1]!)
    expect(manifests.length).toBeGreaterThan(0)

    expect(sparsePaths).toContain('/scripts/release-test-fingerprint.ts')
    for (const manifest of manifests) {
      expect(sparsePaths, `sparse-checkout must include /${manifest}`).toContain(`/${manifest}`)
    }
  })
})
