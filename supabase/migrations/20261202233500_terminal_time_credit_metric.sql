-- Cloud terminal minutes are a billable credit metric, like build_time.
-- A new enum value cannot be used in the transaction that adds it, so it gets
-- its own migration before 20261202233600_terminal_sessions.sql uses it.
ALTER TYPE public.credit_metric_type ADD VALUE IF NOT EXISTS 'terminal_time';
