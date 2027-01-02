import { describe, expect, it } from 'vitest'
import { __queueConsumerTestUtils__, MAX_QUEUE_READS } from '../backend/functions/_backend/triggers/queue_consumer.ts'

describe('queue retry budget', () => {
  it('caps every queue at 5 reads', () => {
    expect(MAX_QUEUE_READS).toBe(5)
    expect(__queueConsumerTestUtils__.getQueueMaxReads('cron_onboarding_refresh_apps')).toBe(MAX_QUEUE_READS)
    expect(__queueConsumerTestUtils__.getQueueMaxReads('on_version_update')).toBe(MAX_QUEUE_READS)
  })
})
