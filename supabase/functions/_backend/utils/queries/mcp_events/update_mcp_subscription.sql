UPDATE public.webhooks
SET secret = COALESCE(:secret::nullable(text), secret),
    expires_at = :expiresAt::timestamptz,
    enabled = true,
    name = :name,
    events = ARRAY[:eventName]::text[],
    delivery_version = 'standard',
    updated_at = now()
WHERE id = :id
RETURNING id, secret, xmin::text AS revision
