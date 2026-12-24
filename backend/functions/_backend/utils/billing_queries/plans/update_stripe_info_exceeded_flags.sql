WITH input AS (
  SELECT
    :mauExceeded::boolean AS mau_exceeded,
    :storageExceeded::boolean AS storage_exceeded,
    :bandwidthExceeded::boolean AS bandwidth_exceeded,
    :buildTimeExceeded::boolean AS build_time_exceeded,
    :terminalTimeExceeded::nullable(boolean) AS terminal_time_exceeded
)
UPDATE public.stripe_info AS si
SET mau_exceeded = input.mau_exceeded,
    storage_exceeded = input.storage_exceeded,
    bandwidth_exceeded = input.bandwidth_exceeded,
    build_time_exceeded = input.build_time_exceeded,
    terminal_time_exceeded = COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded)
FROM input
WHERE si.customer_id = :customerId
  AND ROW(si.mau_exceeded, si.storage_exceeded, si.bandwidth_exceeded, si.build_time_exceeded, si.terminal_time_exceeded)
    IS DISTINCT FROM ROW(input.mau_exceeded, input.storage_exceeded, input.bandwidth_exceeded, input.build_time_exceeded, COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded))
