import { describe, expect, it } from 'vitest'
import { __queueConsumerTestUtils__ } from '../supabase/functions/_backend/triggers/queue_consumer.ts'
import { GRAPHQL_ALIASES_PER_REQUEST, ZONE_BANDWIDTH_BUDGET_ERROR } from '../supabase/functions/_backend/utils/zoneBandwidth.ts'

describe('cron_bandwidth_zone queue throttle', () => {
  it('caps GraphQL aliases, batch size, and HTTP concurrency', () => {
    expect(GRAPHQL_ALIASES_PER_REQUEST).toBe(10)
    expect(__queueConsumerTestUtils__.getQueueBatchSize('cron_bandwidth_zone', 10)).toBe(2)
    expect(__queueConsumerTestUtils__.getQueueHttpConcurrency('cron_bandwidth_zone')).toBe(1)
  })

  it('names the budget error for delayed queue retries', () => {
    expect(ZONE_BANDWIDTH_BUDGET_ERROR).toBe('zone_analytics_budget_depleted')
  })
})