-- Older workers acknowledge URL-less expiry messages without handling them.
-- Run the same guarded transition on acknowledgement, including during rollback.
-- New workers already finalized the row and sent the notification before deletion.
CREATE FUNCTION private.expire_webhook_claim_on_ack() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  owned record;
  payload jsonb := OLD.message -> 'payload';
BEGIN
  -- Malformed queue messages must still be removable.
  IF pg_catalog.pg_input_is_valid(payload ->> 'delivery_id', 'uuid')
     AND pg_catalog.pg_input_is_valid(payload ->> 'webhook_id', 'uuid')
  THEN
    -- Serialize concurrent archives before taking a fresh snapshot of siblings.
    IF NOT COALESCE(OLD.headers @> '{"webhook_expiry":true}'::jsonb, false) THEN
      IF OLD.read_ct <= 5 OR OLD.message ->> 'function_name' IS DISTINCT FROM 'webhook_delivery'
         OR payload ->> 'url' IS NULL THEN
        RETURN OLD;
      END IF;
      SELECT attempt_count, max_attempts, completed_at, next_retry_at INTO owned
      FROM public.webhook_deliveries
      WHERE id = (payload ->> 'delivery_id')::uuid
        AND webhook_id = (payload ->> 'webhook_id')::uuid AND status = 'pending'
      FOR UPDATE;
      IF NOT FOUND THEN
        RETURN OLD;
      END IF;

      -- Apply the same claim rule to the removed source and its siblings.
      -- bool_and is true only when the removed source is the sole eligible
      -- one. No eligible source yields NULL, leaving unrelated work alone.
      IF (
        SELECT pg_catalog.bool_and(source.archived)
        FROM (
          SELECT true AS archived, payload ->> 'for_attempt' AS tag
          UNION ALL
          SELECT false, sibling.message #>> '{payload,for_attempt}'
          FROM pgmq.q_webhook_delivery AS sibling
          WHERE sibling.message #>> '{payload,delivery_id}' = payload ->> 'delivery_id'
            AND sibling.message #>> '{payload,webhook_id}' = payload ->> 'webhook_id'
            AND sibling.message ->> 'function_name' = 'webhook_delivery'
            AND sibling.message #>> '{payload,url}' IS NOT NULL
            AND sibling.read_ct <= 5
            AND owned.attempt_count < LEAST(COALESCE(NULLIF(owned.max_attempts, 0), 5), 5)
        ) AS source
        -- Match increment_webhook_delivery_attempt_count.sql, including
        -- recovery of an unfinished lease by redelivery of an older tag.
        WHERE CASE
          WHEN source.tag IS NULL THEN true
          WHEN pg_catalog.pg_input_is_valid(source.tag, 'integer') THEN
            source.tag::integer = owned.attempt_count + 1
            OR (owned.completed_at IS NULL AND owned.attempt_count > 0
                AND source.tag::integer <= owned.attempt_count)
          ELSE false
        END
      ) IS NOT TRUE THEN
        RETURN OLD;
      END IF;

      -- A non-final owner may still be sending when its source is archived.
      -- Keep the delete atomic with recovery: a send failure retains the source.
      IF owned.completed_at IS NULL AND owned.next_retry_at > pg_catalog.now() THEN
        PERFORM pgmq.send('webhook_delivery'::text, pg_catalog.jsonb_build_object(
          'function_name', 'webhook_delivery',
          'function_type', 'cloudflare',
          'payload', pg_catalog.jsonb_build_object(
            'delivery_id', payload ->> 'delivery_id',
            'webhook_id', payload ->> 'webhook_id',
            'expire_attempt', owned.attempt_count,
            'lease_deadline', owned.next_retry_at::text,
            'payload', pg_catalog.jsonb_build_object(
              'event', payload #> '{payload,event}',
              'event_id', payload #> '{payload,event_id}'
            )
          )
        ), '{"webhook_expiry":true}'::jsonb,
        pg_catalog.ceil(EXTRACT(EPOCH FROM owned.next_retry_at - pg_catalog.now()))::integer + 1);
        RETURN OLD;
      END IF;
    END IF;

    UPDATE public.webhook_deliveries AS delivery
    SET status = 'failed',
        completed_at = COALESCE(completed_at, pg_catalog.now()),
        next_retry_at = NULL,
        -- A rolled-back retry never replaced the previous completed response.
        response_status = CASE WHEN completed_at IS NOT NULL THEN response_status END,
        response_body = CASE WHEN completed_at IS NOT NULL THEN response_body END,
        response_headers = CASE WHEN completed_at IS NOT NULL THEN response_headers END,
        -- Legacy workers treat a recorded duration as permission to reopen failure.
        duration_ms = NULL
    WHERE id = (payload ->> 'delivery_id')::uuid
      AND webhook_id = (payload ->> 'webhook_id')::uuid
      AND status = 'pending'
      -- A future timestamp protects an unfinished HTTP claim. After completion
      -- it only schedules a retry, which cannot run without a queue source.
      AND (completed_at IS NOT NULL OR next_retry_at IS NULL OR next_retry_at <= pg_catalog.now())
      AND (
        CASE WHEN OLD.headers @> '{"webhook_expiry":true}'::jsonb THEN
          completed_at IS NULL
          AND attempt_count::text = payload ->> 'expire_attempt'
          -- Read five is dispatched. Exclude only the source that already
          -- claimed this lease, not a sibling waiting to run its final handler.
          AND NOT EXISTS (
            SELECT 1 FROM pgmq.q_webhook_delivery AS retry
            WHERE retry.message #>> '{payload,delivery_id}' = delivery.id::text
              AND retry.message #>> '{payload,webhook_id}' = delivery.webhook_id::text
              AND retry.message ->> 'function_name' = 'webhook_delivery'
              AND retry.message #>> '{payload,url}' IS NOT NULL
              AND (retry.read_ct < 5
                   OR (retry.read_ct = 5 AND (
                     retry.headers ->> 'webhook_claim_attempt' IS DISTINCT FROM delivery.attempt_count::text
                     OR retry.headers ->> 'webhook_claim_deadline' IS DISTINCT FROM delivery.next_retry_at::text
                   )))
              AND delivery.attempt_count < LEAST(COALESCE(NULLIF(delivery.max_attempts, 0), 5), 5)
              AND CASE
                WHEN retry.message #>> '{payload,for_attempt}' IS NULL THEN true
                WHEN pg_catalog.pg_input_is_valid(retry.message #>> '{payload,for_attempt}', 'integer') THEN
                  (retry.message #>> '{payload,for_attempt}')::integer <= delivery.attempt_count + 1
                ELSE false
              END
          )
          AND CASE WHEN pg_catalog.pg_input_is_valid(payload ->> 'lease_deadline', 'timestamptz')
                   THEN next_retry_at = (payload ->> 'lease_deadline')::timestamptz
                   ELSE false END
        ELSE true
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
