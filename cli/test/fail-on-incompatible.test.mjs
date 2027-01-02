/**
 * Unit tests for the pure `--fail-on-incompatible` gate decision.
 *
 * `shouldBlockIncompatibleUpload` is the side-effect-free helper that decides
 * whether an incompatible upload must be aborted (exit non-zero) instead of
 * uploaded. The gate in `uploadBundleInternal` is driven by this function so the
 * matrix below is the tested source of truth.
 */
import assert from 'node:assert/strict'
import { shouldBlockIncompatibleUpload } from '../src/bundle/builder-cta.ts'
import { checkValidOptions } from '../src/bundle/upload.ts'
import { rejectOrAcceptIncompatibleChannelBundle } from '../src/channel/set.ts'
import { shouldCapturePosthogException } from '../src/posthog.ts'
import { test } from 'bun:test'

// --- The flag is off: never block (current behavior preserved) ---

test('compatible bundle is never blocked', () => {
  assert.equal(shouldBlockIncompatibleUpload({
    incompatible: false,
    failOnIncompatible: true,
    interactive: false,
    builderAction: 'continue',
  }), false)
})

test('incompatible without the flag is not blocked (current behavior)', () => {
  assert.equal(shouldBlockIncompatibleUpload({
    incompatible: true,
    failOnIncompatible: false,
    interactive: false,
    builderAction: 'continue',
  }), false)
})

// --- The flag is on + incompatible ---

// Covers the helper's `interactive: false` branch for completeness. In
// production the non-interactive (CI) path does not actually reach
// `shouldBlockIncompatibleUpload`: it is guarded directly in
// `uploadBundleInternal` (`if (options.failOnIncompatible && !interactive)
// uploadFailIncompatible(...)`) before `maybePromptBuilderCta` runs.
test('incompatible + flag + CI (non-interactive) blocks', () => {
  assert.equal(shouldBlockIncompatibleUpload({
    incompatible: true,
    failOnIncompatible: true,
    interactive: false,
    builderAction: 'continue',
  }), true)
})

// --- `--fail-on-incompatible` + `--ignore-metadata-check` are mutually exclusive ---

test('--fail-on-incompatible together with --ignore-metadata-check is rejected', () => {
  assert.throws(
    () => checkValidOptions({ failOnIncompatible: true, ignoreMetadataCheck: true }),
    (error) => {
      assert.ok(error instanceof Error, 'expected an Error to be thrown')
      assert.match(error.message, /--fail-on-incompatible/, 'message should mention --fail-on-incompatible')
      assert.match(error.message, /--ignore-metadata-check/, 'message should mention --ignore-metadata-check')
      return true
    },
  )
})

test('partial S3 configuration is rejected before upload side effects', () => {
  assert.throws(
    () => checkValidOptions({ s3BucketName: 'bundle-bucket' }),
    /for S3 upload you need to provide/,
  )
})

test('complete S3 configuration passes upload option validation', () => {
  assert.doesNotThrow(() => checkValidOptions({
    s3Apikey: 'access-key',
    s3Apisecret: 'secret-key',
    s3BucketName: 'bundle-bucket',
    s3Endpoint: 's3.example.test',
    s3Port: 443,
    s3Region: 'test-region',
  }))
})

const completeS3Options = {
  s3Apikey: 'access-key',
  s3Apisecret: 'secret-key',
  s3BucketName: 'bundle-bucket',
  s3Endpoint: 's3.example.test',
  s3Port: 443,
  s3Region: 'test-region',
}

for (const deltaFlag of ['delta', 'deltaOnly', 'partial', 'partialOnly']) {
  test(`${deltaFlag} together with S3 options is rejected`, () => {
    assert.throws(() => checkValidOptions({ ...completeS3Options, [deltaFlag]: true }), /with S3 upload options/)
  })
}

test('explicit delta with S3 options is still rejected on a re-check (userRequestedDelta true)', () => {
  assert.throws(
    () => checkValidOptions({ ...completeS3Options, delta: true, userRequestedDelta: true }),
    /with S3 upload options/,
  )
})

test('--rollout-advance with --dry-upload is rejected', () => {
  assert.throws(
    () => checkValidOptions({ rolloutAdvance: true, dryUpload: true }),
    (error) => {
      assert.ok(error instanceof Error, 'expected an Error to be thrown')
      assert.match(error.message, /--rollout-advance/, 'message should mention --rollout-advance')
      return true
    },
  )
})

test('channel set throws when incompatible and not accepted', () => {
  assert.throws(
    () => rejectOrAcceptIncompatibleChannelBundle({
      silent: true,
      acceptIncompatible: false,
      incompatible: true,
      finalCompatibility: [],
      heading: 'nope',
      errorMessage: 'Bundle is not compatible with production channel',
    }),
    (error) => {
      assert.match(error.message, /Bundle is not compatible with production channel/)
      // An expected rejection, not a crash: error tracking must skip it.
      assert.equal(shouldCapturePosthogException(error), false)
      return true
    },
  )
})

test('channel set continues when incompatible and accepted', () => {
  assert.doesNotThrow(() => rejectOrAcceptIncompatibleChannelBundle({
    silent: true,
    acceptIncompatible: true,
    incompatible: true,
    finalCompatibility: [],
    heading: 'nope',
    errorMessage: 'Bundle is not compatible with production channel',
  }))
})
