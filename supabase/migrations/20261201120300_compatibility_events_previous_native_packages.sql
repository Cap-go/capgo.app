-- Snapshot of the previous (baseline) bundle's native packages on each
-- compatibility event. Strategy-gated events are rechecked when a later change
-- exposes their baseline; the snapshot keeps that recheck working after the
-- baseline bundle row is purged (delete_old_deleted_versions).
ALTER TABLE public.compatibility_events
  ADD COLUMN IF NOT EXISTS previous_native_packages jsonb;

COMMENT ON COLUMN public.compatibility_events.previous_native_packages IS
  'Native packages of the previous bundle when the event was recorded, kept after that bundle is purged.';
