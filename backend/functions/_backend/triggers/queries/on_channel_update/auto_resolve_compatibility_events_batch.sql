UPDATE public.compatibility_events AS ce
SET
  resolved_at = COALESCE(ce.resolved_at, :resolvedAt::timestamptz),
  resolved_by = NULL,
  resolution_kind = 'auto_compatible',
  resolution_note = v.note
FROM unnest(:eventIds::bigint[], :notes::text[]) AS v(id, note)
WHERE ce.id = v.id AND ce.resolved_at IS NULL
