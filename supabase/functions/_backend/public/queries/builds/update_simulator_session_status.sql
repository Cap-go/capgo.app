WITH input AS (
  SELECT :status::text AS status
)
UPDATE public.simulator_sessions
SET status = input.status,
    url = COALESCE(:url::nullable(text), url),
    emulator_id = COALESCE(:emulatorId::nullable(text), emulator_id),
    started_at = CASE WHEN input.status = 'in-progress' AND started_at IS NULL THEN now() ELSE started_at END,
    finished_at = CASE WHEN input.status IN ('stopped', 'errored') THEN COALESCE(:finishedAt::nullable(timestamptz), now()) ELSE finished_at END,
    updated_at = now()
FROM input
WHERE id = :id::uuid
RETURNING id
