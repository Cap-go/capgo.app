DELETE FROM public.http_dispatch_outbox AS o
WHERE o.id IN (
  SELECT id FROM public.http_dispatch_outbox
  ORDER BY id
  LIMIT :claimLimit
  FOR UPDATE SKIP LOCKED
)
RETURNING o.id::text, o.target, o.url, o.body, o.timeout_ms, o.calls
