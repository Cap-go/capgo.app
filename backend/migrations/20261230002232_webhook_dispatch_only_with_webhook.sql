-- Queue a webhook_dispatcher message only when the org has an enabled webhook.
-- Every audit row used to queue one, and each message woke a Durable Object that
-- found nothing to send for almost every org. Console webhooks and MCP event
-- subscriptions are both rows of public.webhooks. The check stays coarse on
-- purpose: event types, MCP filters, expiry and verification are the dispatcher's.
-- Served by the partial index webhooks_enabled_idx (org_id, enabled) WHERE enabled.
-- Owner, grants and the on_audit_log_webhook trigger are unchanged.
CREATE OR REPLACE FUNCTION public.trigger_webhook_on_audit_log() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- Account deletion removes org webhooks in the same transaction. Do not queue
  -- the final org event or its child resource events with no surviving recipient.
  IF pg_catalog.current_setting('capgo.deleting_org_id', true) = NEW.org_id::text
    OR (NEW.table_name = 'orgs' AND NEW.operation = 'DELETE') THEN
    RETURN NEW;
  END IF;
  -- Nobody to notify: skip the message.
  IF NOT EXISTS (
    SELECT 1
    FROM public.webhooks AS webhook
    WHERE webhook.org_id = NEW.org_id
      AND webhook.enabled = true
  ) THEN
    RETURN NEW;
  END IF;
  -- Queue the audit log event for webhook dispatch
  PERFORM pgmq.send(
    'webhook_dispatcher',
    jsonb_build_object(
      'function_name', 'webhook_dispatcher',
      'function_type', 'cloudflare',
      'payload', jsonb_build_object(
        'audit_log_id', NEW.id,
        'table_name', NEW.table_name,
        'operation', NEW.operation,
        'org_id', NEW.org_id,
        'record_id', NEW.record_id,
        'old_record', NEW.old_record,
        'new_record', NEW.new_record,
        'changed_fields', NEW.changed_fields,
        'user_id', NEW.user_id,
        'actor_type', NEW.actor_type,
        'actor_user_id', NEW.actor_user_id,
        'actor_user_email', NEW.actor_user_email,
        'actor_apikey_id', NEW.actor_apikey_id,
        'actor_apikey_name', NEW.actor_apikey_name,
        'created_at', NEW.created_at
      )
    )
  );
  RETURN NEW;
END;
$$;
