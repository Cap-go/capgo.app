import { describe, expect, it } from 'vitest'
import {
  buildRegistryCliVersionCurlArgs,
  comparePublishedCliTags,
  extractPublishedCliRpcCalls,
  extractPublishedCliRpcCallsFromSource,
  loadPublishedCliRpcFloorTag,
  normalizePublishedCliNpmVersions,
  npmCliVersionManifestExists,
  pickaxePatchHasOnlyRpcRemovals,
  pickaxePatchRequiresIntermediateVerification,
  REGISTRY_CLI_VERSION_CURL_MAX_TIME_SECONDS,
  resolveLatestPublishedCliTag,
  resolvePublishedCliNpmInstallVersion,
  resolvePublishedCliRpcContract,
  resolvePublishedCliRpcSourceTag,
  rpcCallMatchesOverload,
} from '../scripts/published-cli-contract.ts'

function mockGitWithShallowDefaults(runGit: (args: string[]) => string) {
  return (args: string[]) => {
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository')
      return 'false'
    if (args[0] === 'config' && args[1] === '--get' && args[2] === 'remote.origin.promisor')
      throw Object.assign(new Error('missing'), { status: 1 })
    return runGit(args)
  }
}

function grepCliTagArgs(args: string[]): string[] {
  return args.filter(arg => arg.startsWith('cli-'))
}

describe('published CLI contract helpers', () => {
  it.concurrent('sorts cli tags by semver', () => {
    expect(comparePublishedCliTags('cli-8.42.4', 'cli-8.42.5')).toBeLessThan(0)
    expect(comparePublishedCliTags('cli-8.42.5', 'cli-8.42.5')).toBe(0)
    expect(comparePublishedCliTags('cli-8.43.0', 'cli-8.42.5')).toBeGreaterThan(0)
    expect(comparePublishedCliTags('cli-8.42.5', 'cli-8.42.5-rc.1')).toBeGreaterThan(0)
  })

  it.concurrent('prefers stable cli tags over prerelease tags with the same version', () => {
    const tag = resolveLatestPublishedCliTag((args) => {
      if (args[0] === 'tag')
        return 'cli-8.42.5-rc.1\ncli-8.42.5\ncli-8.42.4'
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    })

    expect(tag).toBe('cli-8.42.5')
  })

  it.concurrent('uses the git tag matching the npm package under test for rpc extraction', () => {
    const sourceTag = resolvePublishedCliRpcSourceTag('cli-8.42.5', '8.42.3', (args) => {
      if (args[0] === 'rev-parse')
        return 'ok'
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    })

    expect(sourceTag).toBe('cli-8.42.3')
  })

  it.concurrent('treats a git grep with no matches as no rpc calls', () => {
    const calls = extractPublishedCliRpcCalls('cli-8.90.1', (args) => {
      if (args[0] === 'grep')
        throw Object.assign(new Error('Command failed: git grep'), { status: 1 })
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    })

    expect(calls).toEqual([])
  })

  it.concurrent('still fails on real git grep errors', () => {
    expect(() => extractPublishedCliRpcCalls('cli-8.90.1', () => {
      throw Object.assign(new Error('fatal: bad revision'), { status: 128 })
    })).toThrow('bad revision')
  })

  it.concurrent('uses the latest tag when it still calls RPCs', () => {
    const contract = resolvePublishedCliRpcContract('cli-8.90.1', mockGitWithShallowDefaults((args) => {
      if (args[0] === 'tag')
        return 'cli-8.89.0\ncli-8.90.0\ncli-8.90.1\ncli-8.91.0'
      if (args[0] === 'grep') {
        if (args.includes('cli-8.90.1'))
          return 'cli-8.90.1:cli/src/api.ts'
        throw Object.assign(new Error('no match'), { status: 1 })
      }
      if (args[0] === 'show')
        return `supabase.rpc('get_user_id', { apikey })`
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }))

    expect(contract.rpcSourceTag).toBe('cli-8.90.1')
    expect(contract.gitGrepCalls).toBe(1)
    expect(contract.rpcCalls.map(call => call.name)).toEqual(['get_user_id'])
  })

  it.concurrent('bounds the registry curl probe with a transfer deadline', () => {
    expect(buildRegistryCliVersionCurlArgs('8.42.5')).toEqual([
      '-sf',
      '--max-time',
      String(REGISTRY_CLI_VERSION_CURL_MAX_TIME_SECONDS),
      'https://registry.npmjs.org/@capgo/cli/8.42.5',
    ])
  })

  it.concurrent('treats a pickaxe patch with only rpc removals as safe for the floor fast path', () => {
    const patch = '--- a/cli/src/api.ts\n+++ b/cli/src/api.ts\n- supabase.rpc(\'get_user_id\', { apikey })'
    expect(pickaxePatchHasOnlyRpcRemovals(patch)).toBe(true)
    expect(pickaxePatchRequiresIntermediateVerification(patch)).toBe(false)
  })

  it.concurrent('requires intermediate verification when pickaxe shows rpc replacements', () => {
    const patch = [
      '--- a/cli/src/api.ts',
      '+++ b/cli/src/api.ts',
      '- supabase.rpc(\'get_user_id\', { apikey })',
      '+ supabase.rpc(\'new_oracle_rpc\', { apikey })',
    ].join('\n')
    expect(pickaxePatchRequiresIntermediateVerification(patch)).toBe(true)
    expect(pickaxePatchHasOnlyRpcRemovals(patch)).toBe(false)
  })

  it.concurrent('uses the pinned floor with pickaxe verification when the latest tag dropped RPCs', () => {
    const floorTag = loadPublishedCliRpcFloorTag()
    expect(floorTag).toBe('cli-8.90.0')

    const contract = resolvePublishedCliRpcContract('cli-8.90.1', mockGitWithShallowDefaults((args) => {
      if (args[0] === 'tag')
        return 'cli-8.89.0\ncli-8.90.0\ncli-8.90.1\ncli-8.91.0'
      if (args[0] === 'log')
        return 'commit x\n--- a/cli/src/api.ts\n+++ b/cli/src/api.ts\n- supabase.rpc(\'get_user_id\', { apikey })'
      if (args[0] === 'grep') {
        const cliTags = grepCliTagArgs(args)
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.90.0')
          return 'cli-8.90.0:cli/src/api.ts'
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.90.1')
          throw Object.assign(new Error('no match'), { status: 1 })
        throw Object.assign(new Error('no match'), { status: 1 })
      }
      if (args[0] === 'show')
        return `supabase.rpc('get_user_id', { apikey })`
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }))

    expect(contract.rpcSourceTag).toBe(floorTag)
    expect(contract.gitGrepCalls).toBe(3)
    expect(contract.rpcCalls.map(call => call.name)).toEqual(['get_user_id'])
  })

  it.concurrent('throws when removal-only pickaxe hides an intermediate argument-key edit', () => {
    expect(() => resolvePublishedCliRpcContract('cli-8.91.0', mockGitWithShallowDefaults((args) => {
      if (args[0] === 'tag')
        return 'cli-8.90.0\ncli-8.90.5\ncli-8.91.0'
      if (args[0] === 'log')
        return 'commit x\n--- a/cli/src/api.ts\n+++ b/cli/src/api.ts\n- supabase.rpc(\'get_user_id\', { apikey })'
      if (args[0] === 'grep') {
        const cliTags = grepCliTagArgs(args)
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.91.0')
          throw Object.assign(new Error('no match'), { status: 1 })
        if (cliTags.length >= 3)
          return 'cli-8.90.0:cli/src/api.ts\ncli-8.90.5:cli/src/api.ts'
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.90.0')
          return 'cli-8.90.0:cli/src/api.ts'
        throw Object.assign(new Error('no match'), { status: 1 })
      }
      if (args[0] === 'show') {
        if (args[1]?.includes('cli-8.90.5')) {
          return `await supabase.rpc('get_user_id', {
  capgkey: apikey,
})`
        }
        return `supabase.rpc('get_user_id', { apikey })`
      }
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }))).toThrow(/reintroduced RPC calls/i)
  })

  it.concurrent('throws when the pinned floor tag no longer calls RPCs', () => {
    expect(() => resolvePublishedCliRpcContract('cli-8.90.1', mockGitWithShallowDefaults((args) => {
      if (args[0] === 'tag')
        return 'cli-8.90.0\ncli-8.90.1'
      if (args[0] === 'grep')
        throw Object.assign(new Error('no match'), { status: 1 })
      if (args[0] === 'log')
        return ''
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }))).toThrow(/floor tag cli-8\.90\.0 no longer calls/i)
  })

  it.concurrent('throws when rpc replacement and removal hide behind an empty shallow pickaxe', () => {
    expect(() => resolvePublishedCliRpcContract('cli-8.91.0', (args) => {
      if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository')
        return 'true'
      if (args[0] === 'config' && args[2] === 'remote.origin.promisor')
        return ''
      if (args[0] === 'tag')
        return 'cli-8.90.0\ncli-8.90.5\ncli-8.91.0'
      if (args[0] === 'log')
        return ''
      if (args[0] === 'grep') {
        const cliTags = grepCliTagArgs(args)
        if (cliTags.length >= 3)
          return 'cli-8.90.5:cli/src/api.ts'
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.91.0')
          throw Object.assign(new Error('no match'), { status: 1 })
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.90.0')
          return 'cli-8.90.0:cli/src/api.ts'
        throw Object.assign(new Error('no match'), { status: 1 })
      }
      if (args[0] === 'show') {
        if (args[1]?.includes('cli-8.90.5'))
          return `supabase.rpc('new_oracle_rpc', { apikey })`
        return `supabase.rpc('get_user_id', { apikey })`
      }
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    })).toThrow(/reintroduced RPC calls/i)
  })

  it.concurrent('uses one batched grep when shallow pickaxe history is missing and only the floor still has rpcs', () => {
    const contract = resolvePublishedCliRpcContract('cli-8.91.0', (args) => {
      if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository')
        return 'true'
      if (args[0] === 'config' && args[2] === 'remote.origin.promisor')
        return ''
      if (args[0] === 'tag')
        return 'cli-8.90.0\ncli-8.90.5\ncli-8.91.0'
      if (args[0] === 'log')
        return ''
      if (args[0] === 'grep') {
        const cliTags = grepCliTagArgs(args)
        if (cliTags.length >= 3)
          return 'cli-8.90.0:cli/src/api.ts'
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.91.0')
          throw Object.assign(new Error('no match'), { status: 1 })
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.90.0')
          return 'cli-8.90.0:cli/src/api.ts'
        throw Object.assign(new Error('no match'), { status: 1 })
      }
      if (args[0] === 'show')
        return `supabase.rpc('get_user_id', { apikey })`
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    })

    expect(contract.rpcSourceTag).toBe('cli-8.90.0')
    expect(contract.gitGrepCalls).toBe(3)
    expect(contract.isShallow).toBe(true)
  })

  it.concurrent('throws when replacement then removal is visible only through -G pickaxe', () => {
    expect(() => resolvePublishedCliRpcContract('cli-8.90.2', mockGitWithShallowDefaults((args) => {
      if (args[0] === 'tag')
        return 'cli-8.90.0\ncli-8.90.1\ncli-8.90.2'
      if (args[0] === 'log') {
        expect(args).toEqual(['log', 'cli-8.90.0..cli-8.90.2', '-G', String.raw`\.rpc\(`, '-p', '--', 'cli/src'])
        return [
          '--- a/cli/src/api.ts',
          '+++ b/cli/src/api.ts',
          '- supabase.rpc(\'get_user_id\', { apikey })',
          '+ supabase.rpc(\'new_oracle_rpc\', { apikey })',
          '--- a/cli/src/api.ts',
          '+++ b/cli/src/api.ts',
          '- supabase.rpc(\'new_oracle_rpc\', { apikey })',
        ].join('\n')
      }
      if (args[0] === 'grep') {
        const cliTags = grepCliTagArgs(args)
        if (cliTags.length >= 3)
          return 'cli-8.90.1:cli/src/api.ts'
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.90.2')
          throw Object.assign(new Error('no match'), { status: 1 })
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.90.0')
          return 'cli-8.90.0:cli/src/api.ts'
        throw Object.assign(new Error('no match'), { status: 1 })
      }
      if (args[0] === 'show') {
        if (args[1]?.includes('cli-8.90.1'))
          return `supabase.rpc('new_oracle_rpc', { apikey })`
        return `supabase.rpc('get_user_id', { apikey })`
      }
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }))).toThrow(/reintroduced RPC calls/i)
  })

  it.concurrent('throws when a newer tag reintroduces RPCs the floor does not cover', () => {
    expect(() => resolvePublishedCliRpcContract('cli-8.91.0', mockGitWithShallowDefaults((args) => {
      if (args[0] === 'tag')
        return 'cli-8.90.0\ncli-8.90.5\ncli-8.91.0'
      if (args[0] === 'log')
        return 'commit x\n--- a/cli/src/api.ts\n+++ b/cli/src/api.ts\n+ supabase.rpc(\'new_oracle_rpc\', { apikey })'
      if (args[0] === 'grep') {
        const cliTags = grepCliTagArgs(args)
        if (cliTags.length >= 3)
          return 'cli-8.90.5:cli/src/api.ts'
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.91.0')
          throw Object.assign(new Error('no match'), { status: 1 })
        if (cliTags.length === 1 && cliTags[0] === 'cli-8.90.0')
          return 'cli-8.90.0:cli/src/api.ts'
        throw Object.assign(new Error('no match'), { status: 1 })
      }
      if (args[0] === 'show') {
        if (args[1]?.includes('cli-8.90.5'))
          return `supabase.rpc('new_oracle_rpc', { apikey })`
        return `supabase.rpc('get_user_id', { apikey })`
      }
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }))).toThrow(/reintroduced RPC calls/i)
  })

  it.concurrent('ignores cli-helper tags when resolving the latest published CLI tag', () => {
    const tag = resolveLatestPublishedCliTag((args) => {
      if (args[0] === 'tag')
        return 'cli-helper-1.1.1-rc.1\ncli-8.42.4\ncli-8.42.5'
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    })

    expect(tag).toBe('cli-8.42.5')
  })

  it.concurrent('normalizes single-string npm versions responses', () => {
    expect(normalizePublishedCliNpmVersions('8.42.3')).toEqual(['8.42.3'])
    expect(normalizePublishedCliNpmVersions(['8.42.1', '8.42.3'])).toEqual(['8.42.1', '8.42.3'])
  })

  it.concurrent('uses the single-version npm manifest when the git tag version is published', () => {
    const registryCalls: string[] = []
    const npmCalls: string[][] = []
    const version = resolvePublishedCliNpmInstallVersion(
      'cli-8.42.5',
      (args) => {
        npmCalls.push(args)
        throw new Error(`Unexpected npm call: ${args.join(' ')}`)
      },
      (registryVersion) => {
        registryCalls.push(registryVersion)
        return registryVersion === '8.42.5'
      },
    )

    expect(version).toBe('8.42.5')
    expect(registryCalls).toEqual(['8.42.5'])
    expect(npmCalls).toEqual([])
    expect(npmCliVersionManifestExists('8.42.5', () => true)).toBe(true)
  })

  it.concurrent('falls back to the full npm versions list only when the single-version manifest is missing', () => {
    const npmCalls: string[][] = []
    const version = resolvePublishedCliNpmInstallVersion(
      'cli-8.42.5',
      (args) => {
        npmCalls.push(args)
        if (args[0] === 'view' && args[1] === '@capgo/cli' && args[2] === 'versions')
          return JSON.stringify(['8.42.1', '8.42.2', '8.42.3'])
        throw new Error(`Unexpected npm call: ${args.join(' ')}`)
      },
      () => false,
    )

    expect(version).toBe('8.42.3')
    expect(npmCalls).toEqual([['view', '@capgo/cli', 'versions', '--json']])
  })

  it.concurrent('extracts rpc calls and argument keys from CLI source', () => {
    const source = `
      await supabase.rpc('get_user_id', { apikey }).single()
      await supabase.rpc('get_orgs_v7')
      await supabase.rpc('cli_check_permission' as any, {
        apikey,
        permission_key: permissionKey,
        org_id: scope.orgId ?? null,
        app_id: scope.appId ?? null,
        channel_id: scope.channelId ?? null,
      })
    `

    expect(extractPublishedCliRpcCallsFromSource(source)).toEqual([
      { name: 'cli_check_permission', argKeys: ['apikey', 'app_id', 'channel_id', 'org_id', 'permission_key'] },
      { name: 'get_orgs_v7', argKeys: [] },
      { name: 'get_user_id', argKeys: ['apikey'] },
    ])
  })

  it.concurrent('unions rpc arg keys from ternary object literals', () => {
    const source = `
      await supabase
        .rpc('has_usage_credits_org', appId ? { orgid: orgId, appid: appId } : { orgid: orgId })
        .single()
    `

    expect(extractPublishedCliRpcCallsFromSource(source)).toEqual([
      { name: 'has_usage_credits_org', argKeys: ['appid', 'orgid'] },
    ])
  })

  it.concurrent('extracts multiline rpc args from chained supabase calls', () => {
    const source = `
      const { data: bundleRows } = await withSupabaseSource('channels.currentBundleName', () => supabase
        .rpc('get_channel_current_bundle_rbac' as any, {
          p_app_id: appId,
          p_channel_id: channelId,
        }))
    `

    expect(extractPublishedCliRpcCallsFromSource(source)).toEqual([
      { name: 'get_channel_current_bundle_rbac', argKeys: ['p_app_id', 'p_channel_id'] },
    ])
  })

  it.concurrent('marks dynamic rpc args as unresolved instead of zero-arg', () => {
    const source = `
      await supabase.rpc('is_allowed_action_org_action', args)
    `

    expect(extractPublishedCliRpcCallsFromSource(source)).toEqual([
      { name: 'is_allowed_action_org_action', argKeys: null },
    ])
  })

  it.concurrent('marks unknown rpc casts as unresolved instead of zero-arg', () => {
    const source = `
      await supabase.rpc('get_user_id' as unknown as never, { apikey })
    `

    expect(extractPublishedCliRpcCallsFromSource(source)).toEqual([
      { name: 'get_user_id', argKeys: null },
    ])
  })

  it.concurrent('matches postgrest overloads from provided rpc argument keys', () => {
    expect(rpcCallMatchesOverload(
      { name: 'get_user_id', argKeys: ['apikey'] },
      ['apikey'],
      0,
      1,
    )).toBe(true)

    expect(rpcCallMatchesOverload(
      { name: 'get_user_id', argKeys: ['apikey', 'app_id'] },
      ['apikey', 'app_id'],
      0,
      2,
    )).toBe(true)

    expect(rpcCallMatchesOverload(
      { name: 'get_user_id', argKeys: ['apikey'] },
      ['apikey', 'app_id'],
      0,
      2,
    )).toBe(false)

    expect(rpcCallMatchesOverload(
      { name: 'get_orgs_v7', argKeys: [] },
      [],
      0,
      0,
    )).toBe(true)

    expect(rpcCallMatchesOverload(
      { name: 'get_channel_current_bundle_rbac', argKeys: [] },
      ['p_app_id', 'p_channel_id'],
      0,
      2,
    )).toBe(false)

    expect(rpcCallMatchesOverload(
      { name: 'get_orgs_v7', argKeys: ['org_id'] },
      ['org_id', 'is_invite'],
      1,
      2,
    )).toBe(true)

    expect(rpcCallMatchesOverload(
      { name: 'get_orgs_v7', argKeys: [] },
      ['org_id', 'is_invite'],
      1,
      2,
    )).toBe(false)

    expect(rpcCallMatchesOverload(
      { name: 'is_allowed_action_org_action', argKeys: null },
      [],
      0,
      0,
    )).toBe(true)
  })
})
