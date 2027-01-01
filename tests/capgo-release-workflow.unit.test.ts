/* eslint-disable no-template-curly-in-string -- Tests assert literal GitHub Actions expressions. */
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface WorkflowStep {
  id?: string
  if?: string
  env?: Record<string, string>
  name?: string
  run?: string
  uses?: string
  with?: Record<string, string>
}

interface WorkflowJob {
  outputs?: Record<string, string>
  name?: string
  if?: string
  needs?: string[] | string
  permissions?: Record<string, string>
  steps?: WorkflowStep[]
  'timeout-minutes'?: number
}

interface WorkflowDefinition {
  concurrency?: {
    'cancel-in-progress'?: boolean
    'group'?: string
  }
  jobs?: Record<string, WorkflowJob>
}

const workflowPaths = {
  tests: new URL('../.github/workflows/tests.yml', import.meta.url),
  bump: new URL('../.github/workflows/bump_version.yml', import.meta.url),
  deploy: new URL('../.github/workflows/build_and_deploy.yml', import.meta.url),
  ios: new URL('../.github/workflows/build_mobile_ios.yml', import.meta.url),
  android: new URL('../.github/workflows/build_mobile_android.yml', import.meta.url),
  schemaSync: new URL('../.github/workflows/sync_schema_types.yml', import.meta.url),
  heavyIndexes: new URL('../.github/workflows/apply_heavy_concurrent_indexes.yml', import.meta.url),
}

async function readWorkflow(path: URL): Promise<string> {
  return readFile(path, 'utf8')
}

function parseWorkflow(source: string): WorkflowDefinition {
  return parse(source) as WorkflowDefinition
}

function getStep(workflow: string, name: string): string {
  const marker = `      - name: ${name}\n`
  const start = workflow.indexOf(marker)
  if (start === -1)
    throw new Error(`Workflow step not found: ${name}`)
  const next = workflow.indexOf('\n      - name:', start + marker.length)
  return workflow.slice(start, next === -1 ? workflow.length : next)
}

describe('native-aware Capgo release workflow', () => {
  it.concurrent('runs backend tests for the shared CLI stream parser', async () => {
    const workflow = parseWorkflow(await readWorkflow(workflowPaths.tests))
    const filter = workflow.jobs?.changes?.steps?.find(step => step.uses?.startsWith('dorny/paths-filter@'))
    const filters = parse(filter?.with?.filters ?? '') as Record<string, string[]>
    expect(filters.backend).toContain('cli/src/ai/sse.ts')
  })

  it.concurrent('never starts deploy or npm publish runs for prerelease tags', async () => {
    const triggers = {
      'build_and_deploy.yml': ['capgo-[0-9]*', '!capgo-*-*'],
      'publish_cli.yml': ['cli-[0-9]*', '!cli-*-*'],
      'publish_notifications.yml': ['notifications-[0-9]*', '!notifications-*-*'],
    }
    for (const [file, tags] of Object.entries(triggers)) {
      const workflow = parse(await readWorkflow(new URL(`../.github/workflows/${file}`, import.meta.url))) as { on?: { push?: { tags?: string[] } } }
      expect(workflow.on?.push?.tags, file).toEqual(tags)
    }
  })

  it.concurrent('cancels superseded source pushes without letting re-runs or bot commits cancel release work', async () => {
    const workflowSource = await readWorkflow(workflowPaths.bump)
    const workflow = parseWorkflow(workflowSource)

    expect(workflow.concurrency?.['cancel-in-progress']).toBe(true)
    expect(workflow.concurrency?.group).toContain('github.run_attempt == 1')
    expect(workflow.concurrency?.group).toContain('!startsWith(github.event.head_commit.message, \'chore(release):\')')
    expect(workflow.concurrency?.group).toContain('!startsWith(github.event.head_commit.message, \'chore(auto-sync):\')')
    expect(workflow.concurrency?.group).toContain('github.ref')
    expect(workflow.concurrency?.group).toContain('github.run_id')
    expect(workflow.concurrency?.group).toContain('github.run_attempt')
    expect(workflow.jobs?.changes?.if).not.toContain('chore(auto-sync):')
    expect(workflow.jobs?.['bump-version']?.if).not.toContain('chore(auto-sync):')
  })

  it.concurrent('allows only unpublished reruns for the current branch tip', async () => {
    const workflow = parseWorkflow(await readWorkflow(workflowPaths.bump))

    for (const jobName of ['changes', 'bump-version']) {
      const steps = workflow.jobs?.[jobName]?.steps ?? []
      const guard = steps.find(step => step.name === 'Validate safe version workflow re-run')
      const checkoutIndex = steps.findIndex(step => step.uses?.startsWith('actions/checkout@'))

      expect(guard, `${jobName} must validate re-runs independently`).toBeDefined()
      expect(guard?.if).toBe('${{ github.run_attempt > 1 }}')
      expect(guard?.run).toContain('git ls-remote --heads origin')
      expect(guard?.run).toContain('current_sha" != "$GITHUB_SHA')
      expect(guard?.run).toContain('git fetch --force --prune --prune-tags origin')
      expect(guard?.run).toContain('all_release_tags="$(git tag --contains "$GITHUB_SHA"')
      expect(guard?.run).toContain('printf \'%s\\n\' "$all_release_tags" | grep -v -- \'-alpha\\.\' || true')
      expect(guard?.run).not.toContain('\'capgo-*-alpha.*\'')
      expect(guard?.run).toContain('A release tag already contains')
      expect(guard?.run).toContain('exit 1')
      expect(steps.indexOf(guard!)).toBeGreaterThan(checkoutIndex)
    }
  })

  it.concurrent('retargets full retries once and pins every job to that immutable attempt target', async () => {
    const workflowSource = await readWorkflow(workflowPaths.deploy)
    const workflow = parseWorkflow(workflowSource)
    const jobs = workflow.jobs ?? {}
    const targetCheckout = jobs.changes?.steps?.find(step => step.name === 'Checkout deployment target')
    const deploymentJobs = [
      'supabase_deploy',
      'deploy_webapp',
      'deploy_api',
      'deploy_translation_worker',
      'deploy_files',
      'deploy_plugin_regions',
      'deploy_snippets',
      'deploy_native_ios',
      'deploy_native_android',
    ]
    const downstreamCheckoutSteps = deploymentJobs.flatMap(jobName => jobs[jobName]?.steps ?? [])
      .filter(step => step.uses?.startsWith('actions/checkout@'))
    const allCheckoutSteps = Object.values(jobs)
      .flatMap(job => job.steps ?? [])
      .filter(step => step.uses?.startsWith('actions/checkout@'))

    expect(workflowSource).toContain('group: ${{ github.workflow }}-production')
    expect(workflowSource).toContain('cancel-in-progress: false')
    expect(workflowSource).toContain('deploy_tag: ${{ steps.target.outputs.deploy_tag }}')
    expect(workflowSource).toContain('deploy_sha: ${{ steps.target.outputs.deploy_sha }}')
    expect(workflowSource).not.toContain('is_alpha')
    expect(workflowSource).toContain('requires_schema_types_sync: ${{ steps.scope.outputs.requires_schema_types_sync }}')
    expect(workflowSource).toContain('bun scripts/resolve-deploy-tag.ts --attempt "${{ github.ref_name }}"')
    expect(workflowSource).toContain('bun scripts/resolve-deploy-tag.ts --assert-current "${{ steps.target.outputs.deploy_tag }}"')
    expect(workflowSource).not.toContain('resolve-deploy-tag.ts "$mode"')
    expect(workflowSource).toContain('bun scripts/deploy-state.ts begin')
    expect(targetCheckout).toMatchObject({
      uses: 'actions/checkout@v6',
      with: { ref: '${{ steps.target.outputs.deploy_sha }}' },
    })
    expect(downstreamCheckoutSteps.length).toBeGreaterThan(0)
    for (const checkout of downstreamCheckoutSteps)
      expect(checkout.with?.ref).toBe('${{ needs.changes.outputs.deploy_sha }}')
    for (const jobName of deploymentJobs) {
      const steps = jobs[jobName]?.steps ?? []
      const checkout = steps.find(step => step.uses?.startsWith('actions/checkout@'))
      const retryGuard = steps.find(step => step.name === 'Reject stale deployment retry')

      expect(retryGuard, `${jobName} must reject stale retries before mutation`).toBeDefined()
      // A shallow checkout has no tags; the guard must fetch them before validating.
      if (String(checkout?.with?.['fetch-depth']) !== '0')
        expect(retryGuard?.run, `${jobName} must fetch tags for retry validation`).toContain('bash .github/scripts/fetch-deploy-tags.sh')
      expect(retryGuard?.if).toBe('${{ github.run_attempt > 1 }}')
      expect(retryGuard?.run).toContain('resolve-deploy-tag.ts --assert-current')
      expect(retryGuard?.run).toContain('needs.changes.outputs.deploy_tag')
    }
    for (const checkout of allCheckoutSteps)
      expect(checkout.uses).toBe('actions/checkout@v6')
    expect(workflowSource).toContain('tag_name: ${{ needs.changes.outputs.deploy_tag }}')
    expect(workflowSource).not.toContain('prerelease:')
    const supabaseDeployIndex = workflowSource.indexOf('  supabase_deploy:')
    expect(supabaseDeployIndex).toBeGreaterThan(-1)
    expect(workflowSource.slice(supabaseDeployIndex)).not.toContain('github.ref')
  })

  it.concurrent('persists intent before deployment and completes actual operations even after failed dependencies', async () => {
    const source = await readWorkflow(workflowPaths.deploy)
    const jobs = parseWorkflow(source).jobs ?? {}
    expect(jobs.changes?.permissions).toMatchObject({ contents: 'write', actions: 'read' })
    const scope = jobs.changes?.steps?.find(step => step.name === 'Resolve deploy scope')
    expect(scope?.run).toContain('deploy-state.ts begin')
    expect(scope?.env?.DEPLOY_SHA).toBe('${{ steps.target.outputs.deploy_sha }}')
    const completion = jobs.record_deployments
    expect(completion?.if).toBe('${{ always() && needs.changes.result == \'success\' }}')
    expect(completion?.needs).toEqual(expect.arrayContaining([
      'changes',
      'supabase_deploy',
      'deploy_api',
      'deploy_translation_worker',
      'deploy_files',
      'deploy_gotrue_worker',
      'deploy_plugin_regions',
    ]))
    expect(completion?.permissions).toMatchObject({ contents: 'write', actions: 'read' })
    const record = completion?.steps?.find(step => step.name === 'Record actual attempt operations with CAS')
    expect(record?.run).toContain('deploy-state.ts complete')
    expect(record?.env).toMatchObject({
      DEPLOY_TAG: '${{ needs.changes.outputs.deploy_tag }}',
      DEPLOY_SHA: '${{ needs.changes.outputs.deploy_sha }}',
      DEPLOY_STATE_OID: '${{ needs.changes.outputs.state_oid }}',
    })
    expect(source).not.toContain('github.event.workflow_run.head_sha')
    expect(source).toContain('matrix: ${{ fromJSON(needs.changes.outputs.plugin_matrix) }}')
    expect(source).toContain('plugin_matrix: ${{ steps.scope.outputs.plugin_matrix }}')
    expect(jobs.deploy_gotrue_worker?.needs).toEqual(['changes'])
  })

  // The Google Cloud SQL read replica is retired: a release must not authenticate to Google
  // Cloud or wait on a replica job again.
  it.concurrent('never touches the retired Google Cloud SQL read replica', async () => {
    const source = await readWorkflow(workflowPaths.deploy)
    for (const retired of ['gcloud', 'setup-gcloud', 'GOOGLE_SERVICE_ACCOUNT', 'read_replica_subscription', 'sync-read-replica-schema'])
      expect(source, retired).not.toContain(retired)
  })

  it.concurrent('keeps post-merge tests and publishes release refs atomically', async () => {
    const workflow = await readWorkflow(workflowPaths.bump)

    expect(workflow).toContain('test:\n    needs: changes')
    expect(workflow).toContain('uses: ./.github/workflows/tests.yml')
    expect(workflow).toContain('needs: [changes, test]')
    expect(workflow).toContain('needs.test.result == \'success\'')
    expect(workflow).toContain('--latest-stable')
    expect(workflow).not.toContain('--latest-alpha')
    expect(workflow).not.toContain('--prerelease alpha')
    expect(workflow).toContain('release-base-sha')
    expect(workflow).toContain('release-tags-before')
    expect(workflow).toContain('scripts/publish-release.ts')
    expect(workflow).not.toContain('git pull')
  })

  it.concurrent('synchronizes production schema and types only after both database deployments', async () => {
    const [bumpSource, deploySource, syncSource] = await Promise.all([
      readWorkflow(workflowPaths.bump),
      readWorkflow(workflowPaths.deploy),
      readWorkflow(workflowPaths.schemaSync),
    ])
    const deploy = parseWorkflow(deploySource)
    const supabaseSteps = (deploy.jobs?.supabase_deploy?.steps ?? []).flatMap(step => [step, ...((step as { parallel?: WorkflowStep[] }).parallel ?? [])])
    const stepIndex = (name: string) => supabaseSteps.findIndex(step => step.name === name)
    const dispatchJob = deploy.jobs?.dispatch_schema_types_sync
    const dispatch = dispatchJob?.steps?.find(step => step.name === 'Dispatch production schema and types sync')
    const syncJob = parseWorkflow(syncSource).jobs?.sync_schema_types
    const syncStep = syncJob?.steps?.find(step => step.name === 'Sync generated schema and types')

    expect(bumpSource).not.toContain('sync_schema_types:')
    expect(bumpSource).not.toContain('has_migration_changes')
    expect(bumpSource).not.toContain('migration_scope')
    // The ~4 minute regeneration runs in its own workflow, dispatched once the primary
    // migrations succeeded, so it never holds the deploy open.
    expect(deploy.jobs?.sync_schema_types).toBeUndefined()
    // A rejected dispatch must not fail supabase_deploy and skip the publishing jobs.
    expect(dispatchJob?.needs).toEqual(['changes', 'supabase_deploy'])
    expect(dispatchJob?.if).toContain('needs.changes.outputs.requires_schema_types_sync == \'true\'')
    expect(dispatchJob?.if).toContain('needs.supabase_deploy.result == \'success\'')
    expect(dispatchJob?.permissions).toEqual({ actions: 'write' })
    expect(dispatch?.run).toContain('gh workflow run sync_schema_types.yml')
    expect(dispatch?.run).toContain('deploy_tag="${{ needs.changes.outputs.deploy_tag }}"')
    expect(stepIndex('Apply Supabase Migrations')).toBeGreaterThan(-1)
    expect(deploy.jobs?.supabase_deploy?.permissions?.actions).toBeUndefined()
    for (const [name, job] of Object.entries(deploy.jobs ?? {}))
      expect(job.needs ?? [], `${name} must not wait for the schema/types dispatch`).not.toContain('dispatch_schema_types_sync')
    expect(syncJob?.if).toContain('startsWith(inputs.deploy_tag, \'capgo-\')')
    expect(syncJob?.permissions?.contents).toBe('write')
    expect(syncStep?.run).toContain('for attempt in 1 2 3')
    expect(syncStep?.run).toContain('refs/remotes/schema-sync/main')
    expect(syncStep?.run).toContain('resolve-deploy-tag.ts --assert-current')
    expect(syncStep?.run).toContain('git diff --name-status -M100% "$DEPLOY_TAG" "$main_sha" -- backend/migrations supabase/migrations')
    expect(syncStep?.run).toContain('$1 != "R100" || $2 !~ /^supabase\\/migrations\\// || $3 !~ /^backend\\/migrations\\// || substr($2, 21) != substr($3, 20)')
    expect(syncStep?.run).toContain('git checkout --detach "$main_sha"')
    // Production is read through its connection string, never through a linked Supabase project.
    expect(syncStep?.env?.TYPES_DB_URL).toBe('${{ secrets.DATABASE_URL_PROD }}')
    expect(syncSource).not.toContain('supabase link')
    expect(syncStep?.run).toContain('src/types/database.types.ts')
    // prod.sql and the types come from containers (pg_dump 18, postgres-meta), not the Supabase CLI,
    // whose pg_dump 17 refuses the Postgres 18 production server.
    expect(syncStep?.run).toContain('bun run schemas')
    expect(syncStep?.run).toContain('bun types')
    expect(syncSource).not.toContain('supabase db dump')
    expect(syncStep?.run).toContain('bun typecheck')
    expect(syncStep?.run).toContain('scripts/publish-schema-types.ts main "$main_sha"')
    expect(syncStep?.run).not.toContain('git pull')
    expect(syncStep?.run).not.toMatch(/git (?:push )?--force/)
  })

  it.concurrent('decides the Capgo version after tests and before standard-version', async () => {
    const workflow = await readWorkflow(workflowPaths.bump)
    const decision = getStep(workflow, 'Resolve Capgo native release bump')

    expect(workflow).toContain('needs: [changes, test]')
    expect(workflow).toContain('needs.test.result == \'success\'')
    expect(workflow.indexOf('Resolve Capgo native release bump')).toBeLessThan(
      workflow.indexOf('Create version bumps'),
    )
    expect(decision).toContain('bun scripts/native-release.ts bump production')
    expect(decision).toContain('DEFAULT_RELEASE_AS: ${{ needs.changes.outputs.capgo_release_as }}')
    expect(workflow).not.toContain('release_as=major')

    const draftGuard = getStep(workflow, 'Require the previous Capgo release before a native release')
    expect(draftGuard).toContain('steps.capgo_version.outputs.native_build == \'true\'')
    expect(draftGuard).toContain('gh release view "$PREVIOUS_TAG"')
    expect(draftGuard).toContain('--json isDraft --jq \'.isDraft\'')
    expect(draftGuard).toContain('if [ "$release_is_draft" != "false" ]')
    expect(draftGuard).toContain('Could not confirm a completed GitHub Release')
    expect(workflow.indexOf('Require the previous Capgo release before a native release')).toBeLessThan(
      workflow.indexOf('Create version bumps'),
    )
    expect(workflow).toContain('CAPGO_RELEASE_AS: ${{ steps.capgo_version.outputs.release_as }}')
  })

  it.concurrent('submits native store builds even when the tests already ran on the PR', async () => {
    const workflow = parseWorkflow(await readWorkflow(workflowPaths.bump))

    expect(workflow.jobs?.['native-store-release']?.if).toContain('!cancelled() && needs.bump-version.result == \'success\'')
  })

  it.concurrent('keeps OTA bundles away from store binaries without their native code', async () => {
    const workflow = await readWorkflow(workflowPaths.deploy)

    expect(workflow).toContain('bun scripts/native-release.ts deploy production')
    expect(workflow).toContain('MIN_UPDATE_VERSION: ${{ needs.build_webapp.outputs.min_update_version }}')
    expect(workflow).toContain('SET_METADATA_STRATEGY: ${{ needs.build_webapp.outputs.set_metadata_strategy }}')
    expect(workflow).toContain('NATIVE_BUILD_NEEDED: ${{ needs.build_webapp.outputs.native_build_needed }}')
  })

  it.each([
    { set: 'true', native: 'false', uploadExit: 0, calls: ['upload', 'set'], status: 0 },
    { set: 'true', native: 'true', uploadExit: 0, calls: ['set', 'upload'], status: 0 },
    { set: 'false', native: 'true', uploadExit: 0, calls: ['upload'], status: 0 },
    // A failed upload must leave the live bundle available.
    { set: 'true', native: 'false', uploadExit: 1, calls: ['upload'], status: 1 },
  ])('switches the channel strategy safely (set=$set native=$native upload=$uploadExit)', async ({ set, native, uploadExit, calls, status }) => {
    const deploy = parseWorkflow(await readWorkflow(workflowPaths.deploy))
    const steps = (deploy.jobs?.deploy_webapp?.steps ?? []).flatMap(step => [step, ...((step as { parallel?: WorkflowStep[] }).parallel ?? [])])
    const script = steps.find(step => step.name === 'Deploy OTA bundle to Capgo')?.run
    const fakeBunx = `bunx() { echo "$*" >&2; case "$*" in *"bundle upload"*) return ${uploadExit};; esac; }`
    const result = spawnSync('bash', ['-e', '-c', `${fakeBunx}\n${script}`], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, MIN_UPDATE_VERSION: '28.0.0', SET_METADATA_STRATEGY: set, NATIVE_BUILD_NEEDED: native },
    })
    const lines = result.stderr.trim().split('\n')

    expect(result.status).toBe(status)
    expect(lines.map(line => line.includes('bundle upload') ? 'upload' : 'set')).toEqual(calls)
    expect(lines.find(line => line.includes('bundle upload'))).toContain('--channel production --min-update-version 28.0.0')
  })

  it.concurrent('uploads OTA before creating the GitHub Release', async () => {
    const workflow = await readWorkflow(workflowPaths.deploy)
    const ota = getStep(workflow, 'Deploy OTA bundle to Capgo')

    expect(ota).toContain('bunx @capgo/cli@latest bundle upload')
    // Native releases upload their OTA bundle too.
    expect(ota).not.toMatch(/^\s+if:/m)
    expect(workflow.indexOf('Deploy OTA bundle to Capgo')).toBeLessThan(
      workflow.indexOf('Create GitHub release'),
    )
    expect(workflow.match(/needs\.deploy_webapp\.outputs\.native_build_needed == 'true'/g)).toHaveLength(2)
  })

  it.concurrent('synchronizes visible versions in every native build request', async () => {
    const workflows = await Promise.all(Object.values(workflowPaths).map(readWorkflow))
    const requestLines = workflows.flatMap(workflow => workflow
      .split('\n')
      .filter(line => line.includes('build request --platform')))
    const iosRequests = requestLines.filter(line => line.includes('--platform ios'))
    const androidRequests = requestLines.filter(line => line.includes('--platform android'))

    expect(iosRequests.length).toBeGreaterThan(0)
    expect(androidRequests.length).toBeGreaterThan(0)
    for (const request of iosRequests)
      expect(request).toContain('--sync-ios-version')
    for (const request of androidRequests)
      expect(request).toContain('--sync-android-version')
  })

  it.concurrent('pushes migrations with CLI v3 and never calls the Supabase project', async () => {
    const [deploySource, pushScript] = await Promise.all([
      readWorkflow(workflowPaths.deploy),
      readFile(new URL('../scripts/push-release-migrations.sh', import.meta.url), 'utf8'),
    ])
    const deploy = parseWorkflow(deploySource)
    const supabaseSteps = (deploy.jobs?.supabase_deploy?.steps ?? []).flatMap(step => [step, ...((step as { parallel?: WorkflowStep[] }).parallel ?? [])])
    const setupCli = supabaseSteps.find(step => step.name === 'Install Supabase CLI')

    expect(setupCli?.uses).toBe('supabase/setup-cli@v3')
    expect(setupCli?.with?.version).toBe('3.x')
    expect(supabaseSteps.map(step => step.run ?? '').join('\n')).not.toContain('supabase link')
    expect(deploy.jobs?.supabase_deploy?.name).toBe('Apply database migrations')
    expect(supabaseSteps.map(step => step.name)).not.toContain('Update functions')
    // The release deploys nothing to the Supabase project: no Edge Functions, no Management API.
    for (const call of ['supabase functions', 'SUPABASE_PROJECT_ID', 'SUPABASE_TOKEN', 'SUPABASE_DB_PASS', 'api.supabase.com', 'hosted-auth-signups'])
      expect(deploySource, call).not.toContain(call)
    expect(deploy.jobs?.sync_hosted_auth_signups).toBeUndefined()
    expect(pushScript).toContain('supabase db push --workdir "$SUPABASE_WORKDIR" --remote="$db_url" --dry-run')
    expect(pushScript).toContain('supabase db push --workdir "$SUPABASE_WORKDIR" --remote="$db_url" --yes')
    expect(pushScript).toContain('supabase db push --workdir "$SUPABASE_WORKDIR" --remote="$db_url" --include-all --yes')
    expect(pushScript).toContain('push_migrations "$DATABASE_URL"')
    expect(pushScript).not.toContain('--db-url')

    const concurrentIndexSql = await readFile(new URL('../scripts/ops/top_queries_concurrent_indexes.sql', import.meta.url), 'utf8')
    const indexJob = deploy.jobs?.apply_concurrent_indexes
    expect(indexJob?.needs).toEqual(['changes', 'supabase_deploy'])
    expect(indexJob?.if).toContain('needs.changes.outputs.supabase == \'true\'')
    expect(indexJob?.if).toContain('needs.supabase_deploy.result == \'success\'')
    expect(indexJob?.if).toContain('github.run_attempt > 1 && needs.supabase_deploy.result == \'skipped\'')
    expect(indexJob?.steps?.some(step => step.name === 'Reject stale deployment retry')).toBe(true)
    const indexStep = indexJob?.steps?.find(step => step.name === 'Apply concurrent production indexes')
    expect(indexStep?.run).toContain('psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/ops/top_queries_concurrent_indexes.sql')
    expect(indexStep?.env?.PGSSLROOTCERT).toBe('system')
    expect(supabaseSteps.some(step => step.name === 'Apply concurrent production indexes')).toBe(false)
    for (const [name, job] of Object.entries(deploy.jobs ?? {})) {
      if (name !== 'dispatch_index_schema_sync')
        expect(job.needs ?? [], `${name} must not wait for concurrent index maintenance`).not.toContain('apply_concurrent_indexes')
      expect(job.needs ?? [], `${name} must not wait for the refresh`).not.toContain('dispatch_index_schema_sync')
    }
    expect(concurrentIndexSql).toContain('SET statement_timeout = 0;')
    expect(concurrentIndexSql).toContain('SET lock_timeout = \'90s\';')
    expect(concurrentIndexSql).toContain('pg_try_advisory_lock')
    expect(concurrentIndexSql).toContain('pg_catalog.pg_stats')
    expect(concurrentIndexSql).toContain('DO $an$')
    expect(concurrentIndexSql).toContain('WHERE NOT EXISTS (')
  })

  it.concurrent('bounds the standalone upload index build without changing other maintenance budgets', async () => {
    const sql = await readFile(new URL('../scripts/ops/top_queries_concurrent_indexes.sql', import.meta.url), 'utf8')
    const start = sql.indexOf('\\if :build_upload_index')
    const block = sql.slice(start, sql.indexOf('\\endif', start))
    const create = block.indexOf('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_app_versions_unfinished_upload')
    expect(start).toBeGreaterThan(sql.indexOf('pg_try_advisory_lock'))
    expect(start).toBeLessThan(sql.indexOf('pg_advisory_unlock'))
    expect(create).toBeGreaterThan(0)
    expect(sql.slice(0, start)).toContain("to_regclass('public.idx_app_versions_unfinished_upload') IS NULL AS build_upload_index")
    expect(block.slice(0, create)).toContain("SET client_connection_check_interval = '5s'")
    expect(block.slice(0, create)).toContain("SET statement_timeout = '20min'")
    expect(block.slice(0, create)).toContain('SET max_parallel_maintenance_workers = 0')
    // Exclude the name from both generated DROP lists and explicit destructive DDL.
    const executable = sql.replace(/^--.*$/gm, '')
    expect(executable.slice(0, executable.lastIndexOf('DROP INDEX'))).not.toContain('idx_app_versions_unfinished_upload')
    expect(executable).not.toMatch(/(?:DROP|REINDEX) INDEX[^;]*idx_app_versions_unfinished_upload/i)
    expect(executable).toContain('Follow coordinated recovery')
    expect(block.slice(create)).toContain('RESET max_parallel_maintenance_workers')
    expect(block.slice(create)).toContain('RESET client_connection_check_interval')
  })

  it.concurrent('keeps heavy stats/audit_logs index builds out of the 30-minute deploy job', async () => {
    const sql = await readFile(new URL('../scripts/ops/top_queries_concurrent_indexes.sql', import.meta.url), 'utf8')
    const heavyNames = [
      'idx_audit_logs_table_record_created_at',
      'idx_audit_logs_org_table_operation_created_at',
      'idx_stats_app_id_action_created_at',
      'idx_stats_app_id_version_name_created_at',
    ]
    const executable = sql.replace(/^--.*$/gm, '')
    const heavyStart = executable.indexOf('\\if :include_heavy_indexes')
    const heavyEnd = executable.indexOf('\\endif', heavyStart)
    expect(executable.indexOf('\\if :{?include_heavy_indexes}')).toBeGreaterThan(-1)
    expect(heavyStart).toBeGreaterThan(executable.indexOf('pg_try_advisory_lock'))
    const outside = executable.slice(0, heavyStart) + executable.slice(heavyEnd)
    const heavy = executable.slice(heavyStart, heavyEnd)
    for (const name of heavyNames) {
      // Built and repaired only in the opt-in section; outside it they only gate cleanup.
      expect(heavy).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} `)
      expect(outside).not.toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} `)
    }
    // stats is the largest table, so its builds run last.
    expect(heavy.indexOf('ON public.stats')).toBeGreaterThan(heavy.lastIndexOf('ON public.audit_logs'))
    // The partial devices index still serves filtered onboarding seeks, so it is kept.
    expect(executable).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_devices_app_onboarding_signals_updated_at')
    expect(executable).not.toContain("('idx_devices_app_onboarding_signals_updated_at', 'idx_devices_app_id_updated_at')")

    const deploy = parseWorkflow(await readWorkflow(workflowPaths.deploy))
    const deployRun = deploy.jobs?.apply_concurrent_indexes?.steps?.find(step => step.id === 'indexes')?.run ?? ''
    expect(deployRun).not.toContain('include_heavy_indexes')

    const workflow = parseWorkflow(await readWorkflow(workflowPaths.heavyIndexes))
    const job = workflow.jobs?.apply_heavy_concurrent_indexes
    expect(workflow.concurrency).toEqual({ 'group': 'heavy-concurrent-indexes-production', 'cancel-in-progress': false })
    expect(Number(job?.['timeout-minutes'])).toBeGreaterThan(30)
    expect(job?.permissions).toEqual({ contents: 'read' })
    const run = job?.steps?.find(step => step.id === 'indexes')?.run ?? ''
    expect(run).toContain('psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v include_heavy_indexes=1 -f scripts/ops/top_queries_concurrent_indexes.sql')
    expect(job?.steps?.find(step => step.id === 'target')?.run).toContain('bun scripts/resolve-deploy-tag.ts --latest')
  })

  it.concurrent('refreshes schema after successful index DDL or a successful maintenance retry', async () => {
    const { jobs } = parseWorkflow(await readWorkflow(workflowPaths.deploy))
    const maintenance = jobs?.apply_concurrent_indexes
    const refresh = jobs?.dispatch_index_schema_sync
    expect(maintenance?.permissions).toEqual({ contents: 'read' })
    expect(maintenance?.outputs?.changed).toBe('${{ steps.indexes.outputs.changed }}')
    expect(refresh?.needs).toEqual(['changes', 'apply_concurrent_indexes'])
    expect(refresh?.if).toBe("${{ !cancelled() && needs.apply_concurrent_indexes.result == 'success' && (needs.apply_concurrent_indexes.outputs.changed == 'true' || github.run_attempt > 1) }}")
    expect(refresh?.permissions).toEqual({ actions: 'write' })
    expect(refresh?.steps).toEqual(jobs?.dispatch_schema_types_sync?.steps)

    const script = maintenance?.steps?.find(step => step.id === 'indexes')?.run
    expect(script).toBeTruthy()
    const run = (tags: string, exit: number) => spawnSync('bash', ['-ec', `
      GITHUB_OUTPUT="$(mktemp)"
      trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
      psql() { printf '%s\\n' "$TAGS"; return "$STATUS"; }
      ${script}
    `], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, DATABASE_URL: 'unused', TAGS: tags, STATUS: String(exit) },
    })
    // The pinned condition uses only operators shared by Actions and JS.
    // Feed the actual step output into the workflow condition, including
    // the empty output of a successful retry after committed DDL.
    const condition = refresh!.if!.slice(3, -2)
    function dispatch(step: ReturnType<typeof run>, attempt: number, cancelled = false) {
      return runInNewContext(condition, {
        cancelled: () => cancelled,
        github: { run_attempt: String(attempt) },
        needs: {
          apply_concurrent_indexes: {
            result: step.status === 0 ? 'success' : 'failure',
            outputs: { changed: step.stdout.includes('changed=true') ? 'true' : '' },
          },
        },
      })
    }
    for (const tags of ['CREATE INDEX', 'DROP INDEX\nCREATE INDEX', 'DROP INDEX']) {
      const result = run(tags, 0)
      expect(result.status).toBe(0)
      expect(result.stdout.match(/changed=true/g)).toHaveLength(1)
      expect(dispatch(result, 1)).toBe(true)
      expect(dispatch(result, 1, true)).toBe(false)
    }
    const noop = run('SET\nDO\nDO', 0)
    expect(noop.status).toBe(0)
    expect(noop.stdout).not.toContain('changed=true')
    const failure = run('CREATE INDEX', 3)
    expect(failure.status).toBe(3)
    expect(failure.stdout).not.toContain('changed=true')
    expect(dispatch(noop, 1)).toBe(false)
    expect(dispatch(failure, 1)).toBe(false)
    expect(dispatch(failure, 2)).toBe(false)
    const retry = run('SET\nDO\nDO', 0)
    expect(dispatch(retry, 2)).toBe(true)
    expect(dispatch(retry, 2, true)).toBe(false)
  })

  it.concurrent('publishes the first dump even if a newer tag supersedes the index refresh', async () => {
    const workflow = parseWorkflow(await readWorkflow(workflowPaths.schemaSync))
    expect(workflow.concurrency).toEqual({ 'group': 'sync-schema-types', 'cancel-in-progress': false })
    const script = workflow.jobs?.sync_schema_types?.steps?.find(step => step.name === 'Sync generated schema and types')?.run ?? ''
    expect(script.match(/--assert-current/g)).toHaveLength(2)
    expect(script).toMatch(/bun run schemas --keep-upload-index\s+bun types/)
    for (const [current, publish] of [['yes', true], ['no', false], ['superseded', false], ['pending', false]] as const) {
      const result = spawnSync('bash', ['-ec', `
        git() {
          if [[ "$1" == diff && "$2" == --quiet ]]; then return 1; fi
          if [[ "$1" == diff && "$CURRENT" == pending ]]; then echo "A backend/migrations/pending.sql"; fi
          return 0
        }
        bun() {
          case "$1" in
            scripts/resolve-deploy-tag.ts) [[ "$CURRENT" == yes || "$CURRENT" == pending || ( "$CURRENT" == superseded && -z "\${generated:-}" ) ]];;
            types) generated=1 ;;
            scripts/publish-schema-types.ts) echo published ;;
          esac
        }
        ${script}
      `], { encoding: 'utf8', env: { PATH: process.env.PATH, CURRENT: current, DEPLOY_TAG: 'capgo-1.0.0', TYPES_DB_URL: 'unused', SCHEMA_TYPES_REMOTE_URL: 'unused' } })
      expect(result.status).toBe(0)
      expect(result.stdout.includes('Schema/types commit published')).toBe(publish)
    }
  })
})
