WITH input AS (
  SELECT :excludeId::nullable(uuid) AS exclude_id
)
SELECT count(*)::int AS count
FROM public.webhooks w
CROSS JOIN input
WHERE w.org_id = :orgId
  AND w.source = 'mcp'
  AND w.enabled = true
  AND (w.expires_at IS NULL OR w.expires_at > now())
  AND (input.exclude_id IS NULL OR w.id <> input.exclude_id)
