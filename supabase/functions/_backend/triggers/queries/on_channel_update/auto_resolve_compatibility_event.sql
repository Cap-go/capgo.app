UPDATE public.compatibility_events
SET resolved_at = :resolvedAt, resolved_by = NULL, resolution_kind = 'auto_compatible', resolution_note = :resolutionNote
WHERE id = :eventId AND resolved_at IS NULL
