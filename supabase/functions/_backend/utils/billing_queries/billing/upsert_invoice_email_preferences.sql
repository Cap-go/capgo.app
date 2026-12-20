INSERT INTO public.invoice_email_preferences (org_id, enabled, recipients)
VALUES (:orgId::uuid, :enabled, :recipients::text[])
ON CONFLICT (org_id) DO UPDATE SET enabled = EXCLUDED.enabled, recipients = EXCLUDED.recipients
