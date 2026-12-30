-- Older workers acknowledge URL-less expiry messages without handling them.
-- Run the same guarded transition on acknowledgement, including during rollback.
-- New workers already finalized the row and sent the notification before deletion.
CREATE FUNCTION private.expire_webhook_claim_on_ack() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  payload jsonb := OLD.message -> 'payload';
BEGIN
  -- Malformed queue messages must still be removable.
  IF pg_catalog.pg_input_is_valid(payload ->> 'delivery_id', 'uuid')
     AND pg_catalog.pg_input_is_valid(payload ->> 'webhook_id', 'uuid')
  THEN
    -- Serialize concurrent archives before taking a fresh snapshot of siblings.
    IF OLD.read_ct > 5 AND NOT COALESCE(OLD.headers @> '{"webhook_expiry":true}'::jsonb, false) THEN
      PERFORM 1 FROM public.webhook_deliveries
      WHERE id = (payload ->> 'delivery_id')::uuid AND status = 'pending'
      FOR UPDATE;
    END IF;

    UPDATE public.webhook_deliveries AS delivery
    SET status = 'failed', completed_at = pg_catalog.now(), next_retry_at = NULL,
        duration_ms = NULL, response_status = NULL, response_body = NULL, response_headers = NULL
    WHERE id = (payload ->> 'delivery_id')::uuid
      AND webhook_id = (payload ->> 'webhook_id')::uuid
      AND status = 'pending'
      AND (next_retry_at IS NULL OR next_retry_at <= pg_catalog.now())
      AND (
        CASE WHEN OLD.headers @> '{"webhook_expiry":true}'::jsonb THEN
          completed_at IS NULL
          AND attempt_count::text = payload ->> 'expire_attempt'
          AND CASE WHEN pg_catalog.pg_input_is_valid(payload ->> 'lease_deadline', 'timestamptz')
                   THEN next_retry_at = (payload ->> 'lease_deadline')::timestamptz
                   ELSE false END
        ELSE
          -- A failed final-read enqueue rolls back the claim. The next read
          -- archives the source without dispatch, so settle only its due work.
          OLD.read_ct > 5 AND OLD.message ->> 'function_name' = 'webhook_delivery'
          AND payload ? 'url'
          -- Early rescheduling can leave two sources for the same attempt.
          -- A hidden message may already be executing its fifth read.
          AND NOT EXISTS (
            SELECT 1 FROM pgmq.q_webhook_delivery AS sibling
            WHERE sibling.message #>> '{payload,delivery_id}' = payload ->> 'delivery_id'
              AND sibling.message #>> '{payload,webhook_id}' = payload ->> 'webhook_id'
              AND sibling.message ->> 'function_name' = 'webhook_delivery'
              AND sibling.message #>> '{payload,url}' IS NOT NULL
              AND sibling.read_ct <= 5
              -- Match increment_webhook_delivery_attempt_count.sql. An unfinished
              -- lease can be recovered by redelivery of an earlier attempt.
              AND delivery.attempt_count < LEAST(COALESCE(NULLIF(delivery.max_attempts, 0), 5), 5)
              AND CASE
                -- A queued untagged source can claim any due attempt, even if
                -- it is too old to settle that attempt on its own archival.
                WHEN sibling.message #>> '{payload,for_attempt}' IS NULL THEN true
                WHEN pg_catalog.pg_input_is_valid(sibling.message #>> '{payload,for_attempt}', 'integer') THEN
                  (sibling.message #>> '{payload,for_attempt}')::integer = delivery.attempt_count + 1
                  OR (delivery.completed_at IS NULL AND delivery.attempt_count > 0
                      AND (sibling.message #>> '{payload,for_attempt}')::integer <= delivery.attempt_count)
                ELSE false
              END
          )
          AND (
            (attempt_count = 0 AND COALESCE(payload ->> 'for_attempt', '1') = '1')
            OR (completed_at IS NOT NULL AND payload ->> 'for_attempt' = (attempt_count + 1)::text)
            -- Legacy workers enqueued untagged retries after recording the result.
            -- An older source must not settle a later attempt's scheduled retry.
            OR (completed_at IS NOT NULL AND attempt_count > 0
                AND next_retry_at IS NOT NULL AND NOT (payload ? 'for_attempt')
                AND OLD.enqueued_at >= completed_at)
            OR (completed_at IS NULL
                AND OLD.headers ->> 'webhook_claim_attempt' = attempt_count::text
                AND OLD.headers ->> 'webhook_claim_deadline' = next_retry_at::text)
          )
        END
      );
  END IF;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.expire_webhook_claim_on_ack() FROM PUBLIC;

-- Reduced database snapshots do not install the pgmq queues.
DO $install$
BEGIN
  IF pg_catalog.to_regclass('pgmq.q_webhook_delivery') IS NOT NULL THEN
    -- Bound sibling checks to this delivery even when the queue is backed up.
    CREATE INDEX q_webhook_delivery_source_idx ON pgmq.q_webhook_delivery
      USING hash ((message #>> '{payload,delivery_id}'))
      WHERE message #>> '{payload,url}' IS NOT NULL;

    CREATE TRIGGER expire_webhook_claim_on_ack
    AFTER DELETE ON pgmq.q_webhook_delivery
    FOR EACH ROW
    -- Check the small header only, avoiding detoasting ordinary webhook bodies.
    WHEN (OLD.read_ct > 5 OR OLD.headers @> '{"webhook_expiry":true}'::jsonb)
    EXECUTE FUNCTION private.expire_webhook_claim_on_ack();
  END IF;
END;
$install$;
