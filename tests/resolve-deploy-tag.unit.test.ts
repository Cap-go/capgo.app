import { describe, expect, it } from 'vitest'
import {
  assertCurrentDeployTag,
  resolveAttemptDeployTag,
  resolveDeployTag,
  resolveLatestDeployTag,
} from '../scripts/resolve-deploy-tag.ts'

const stableSha = '1111111111111111111111111111111111111111'

function gitStub(responses: Record<string, string>, calls: string[][] = []) {
  return (args: string[]) => {
    calls.push(args)
    const key = args.join(' ')
    if (key in responses)
      return responses[key]
    throw new Error(`Unexpected git call: ${key}`)
  }
}

describe('latest deployment tag resolution', () => {
  it.concurrent('resolves the requested event tag without selecting a newer tag', () => {
    const calls: string[][] = []
    const run = (args: string[]) => {
      calls.push(args)
      if (args.join(' ') === 'rev-list -n 1 capgo-12.9.0')
        return stableSha

      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }

    expect(resolveDeployTag('capgo-12.9.0', run)).toEqual({
      sha: stableSha,
      tag: 'capgo-12.9.0',
    })
    expect(calls).toEqual([['rev-list', '-n', '1', 'capgo-12.9.0']])
  })

  it.concurrent.each([
    'capgo-12.0',
    'capgo-12.0.0-alpha.latest',
    'capgo-12.9.0-alpha.3',
    '--stable',
  ])('rejects malformed requested event tag %s', (tag) => {
    expect(() => resolveDeployTag(tag, () => stableSha)).toThrow(
      `Malformed Capgo deployment tag: ${tag}`,
    )
  })

  it.concurrent('rejects a requested tag that does not resolve to a commit', () => {
    expect(() => resolveDeployTag('capgo-12.9.0', () => '')).toThrow(
      'did not resolve to a full commit SHA',
    )
  })

  it.concurrent('accepts the requested tag only while it is current', () => {
    const run = gitStub({
      'rev-list -n 1 capgo-12.10.0': stableSha,
      'tag --list capgo-[0-9]* --sort=-version:refname --sort=-creatordate': 'capgo-12.10.0\ncapgo-12.10.0-alpha.4',
    })

    expect(assertCurrentDeployTag('capgo-12.10.0', run)).toEqual({
      sha: stableSha,
      tag: 'capgo-12.10.0',
    })
  })

  it.concurrent('rejects a stale requested tag without retargeting it', () => {
    const run = gitStub({
      'rev-list -n 1 capgo-12.9.0': stableSha,
      'rev-list -n 1 capgo-12.10.0': '3333333333333333333333333333333333333333',
      'tag --list capgo-[0-9]* --sort=-version:refname --sort=-creatordate': 'capgo-12.10.0\ncapgo-12.9.0',
    })

    expect(() => assertCurrentDeployTag('capgo-12.9.0', run)).toThrow(
      'Deployment tag capgo-12.9.0 is stale; current stable tag is capgo-12.10.0',
    )
  })

  it.concurrent('selects the most recently created stable tag despite an older higher version', () => {
    const calls: string[][] = []
    const run = gitStub({
      'tag --list capgo-[0-9]* --sort=-version:refname --sort=-creatordate': 'capgo-12.10.0\ncapgo-13.0.0\ncapgo-13.0.0-alpha.2',
      'rev-list -n 1 capgo-12.10.0': stableSha,
    }, calls)

    expect(resolveLatestDeployTag(run)).toEqual({
      sha: stableSha,
      tag: 'capgo-12.10.0',
    })
    expect(calls[0]).toEqual([
      'tag',
      '--list',
      'capgo-[0-9]*',
      '--sort=-version:refname',
      '--sort=-creatordate',
    ])
  })

  it.concurrent('skips old prerelease tags that are newer than the latest stable tag', () => {
    const run = gitStub({
      'tag --list capgo-[0-9]* --sort=-version:refname --sort=-creatordate': 'capgo-12.10.0-alpha.4\ncapgo-13.0.0-alpha.10\ncapgo-12.10.0',
      'rev-list -n 1 capgo-12.10.0': stableSha,
    })

    expect(resolveLatestDeployTag(run)).toEqual({
      sha: stableSha,
      tag: 'capgo-12.10.0',
    })
  })

  it.concurrent('rejects a missing deployment target', () => {
    expect(() => resolveLatestDeployTag(() => '')).toThrow(
      'No stable Capgo deployment tag was found',
    )
  })

  it.concurrent('rejects malformed deployment tags before checkout', () => {
    const tag = 'capgo-12.0'
    const run = (args: string[]) => {
      if (args[0] === 'tag')
        return tag

      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }

    expect(() => resolveLatestDeployTag(run)).toThrow(
      `Malformed Capgo deployment tag: ${tag}`,
    )
  })

  it.concurrent('rejects a target that does not resolve to a full commit SHA', () => {
    const run = (args: string[]) => {
      if (args[0] === 'tag')
        return 'capgo-12.10.0'
      if (args[0] === 'rev-list')
        return 'deadbeef'

      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }

    expect(() => resolveLatestDeployTag(run)).toThrow(
      'did not resolve to a full commit SHA',
    )
  })
})

describe('immutable target resolution per attempt', () => {
  it.concurrent('retargets an old-created full rerun to newest stable without using event head_sha', () => {
    const run = gitStub({
      'tag --list capgo-[0-9]* --sort=-version:refname --sort=-creatordate': 'capgo-12.10.0\ncapgo-12.9.0',
      'rev-list -n 1 capgo-12.10.0': stableSha,
    })
    expect(resolveAttemptDeployTag('capgo-12.9.0', 2, run)).toEqual({ tag: 'capgo-12.10.0', sha: stableSha })
    expect(() => resolveAttemptDeployTag('capgo-12.9.0', 0, run)).toThrow('Invalid deployment attempt')
  })

  it.concurrent('rejects stale initial attempts and prerelease tags', () => {
    const run = gitStub({
      'tag --list capgo-[0-9]* --sort=-version:refname --sort=-creatordate': 'capgo-12.11.0\ncapgo-12.10.0-alpha.2',
      'rev-list -n 1 capgo-12.9.0': stableSha,
      'rev-list -n 1 capgo-12.11.0': stableSha,
    })
    expect(() => resolveAttemptDeployTag('capgo-12.9.0-alpha.1', 3, run)).toThrow('Malformed Capgo deployment tag')
    expect(() => resolveAttemptDeployTag('capgo-12.9.0', 1, run)).toThrow('is stale')
    expect(() => assertCurrentDeployTag('capgo-12.9.0', run)).toThrow('is stale')
  })
})
