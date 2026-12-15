SELECT *
FROM public.webhooks
WHERE org_id = :orgId
  AND enabled = true
  AND COALESCE(source, 'console') = 'console'
  AND events @> ARRAY[:tableName]::text[]
