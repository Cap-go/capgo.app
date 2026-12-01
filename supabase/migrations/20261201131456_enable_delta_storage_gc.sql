-- Turns delta storage GC (triggers/cron_delta_storage_gc) on by default.
-- An explicit value already in private.settings is kept, so an operator's
-- 'false' stays the kill switch: set CAPGO_DELTA_STORAGE_GC_ENABLED to 'false'
-- to stop it (the claim and delete-lease functions then refuse every batch).
INSERT INTO private.settings (name, value)
VALUES ('CAPGO_DELTA_STORAGE_GC_ENABLED', 'true')
ON CONFLICT (name) DO NOTHING;
