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
     AND pg_catalog.pg_input_is_valid(payload ->> 'expire_attempt', 'integer')
     AND pg_catalog.pg_input_is_valid(payload ->> 'lease_deadline', 'timestamptz') THEN
    UPDATE public.webhook_deliveries
    SET status = 'failed', completed_at = pg_catalog.now(), next_retry_at = NULL,
        duration_ms = NULL, response_status = NULL, response_body = NULL, response_headers = NULL
    WHERE id = (payload ->> 'delivery_id')::uuid
      AND webhook_id = (payload ->> 'webhook_id')::uuid
      AND status = 'pending'
      AND attempt_count = (payload ->> 'expire_attempt')::integer
      AND completed_at IS NULL
      AND next_retry_at = (payload ->> 'lease_deadline')::timestamptz
      AND next_retry_at <= pg_catalog.now();
  END IF;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.expire_webhook_claim_on_ack() FROM PUBLIC;

-- Reduced database snapshots do not install the pgmq queues.
DO $install$
BEGIN
  IF pg_catalog.to_regclass('pgmq.q_webhook_delivery') IS NOT NULL THEN
    CREATE TRIGGER expire_webhook_claim_on_ack
    AFTER DELETE ON pgmq.q_webhook_delivery
    FOR EACH ROW
    -- Check the small header only, avoiding detoasting ordinary webhook bodies.
    WHEN (OLD.headers @> '{"webhook_expiry":true}'::jsonb)
    EXECUTE FUNCTION private.expire_webhook_claim_on_ack();
  END IF;
END;
$install$;
