WITH input AS (
  SELECT :terminalTimeExceeded::boolean AS terminal_time_exceeded
)
UPDATE public.stripe_info AS si
SET terminal_time_exceeded = input.terminal_time_exceeded
FROM input
WHERE si.customer_id = :customerId
  AND si.terminal_time_exceeded IS DISTINCT FROM input.terminal_time_exceeded
