WITH input AS (
  SELECT
    :isAbovePlan::boolean AS is_above_plan,
    :isGoodPlan::boolean AS is_good_plan,
    :planUsage::bigint AS plan_usage,
    :mauExceeded::boolean AS mau_exceeded,
    :storageExceeded::boolean AS storage_exceeded,
    :bandwidthExceeded::boolean AS bandwidth_exceeded,
    :buildTimeExceeded::boolean AS build_time_exceeded,
    :terminalTimeExceeded::nullable(boolean) AS terminal_time_exceeded,
    :checkBillingGuard::boolean AS check_billing_guard,
    :guardProductId::nullable(text) AS guard_product_id,
    :guardPriceId::nullable(text) AS guard_price_id
)
UPDATE public.stripe_info AS si
SET is_above_plan = input.is_above_plan,
    is_good_plan = input.is_good_plan,
    plan_usage = input.plan_usage,
    mau_exceeded = input.mau_exceeded,
    storage_exceeded = input.storage_exceeded,
    bandwidth_exceeded = input.bandwidth_exceeded,
    build_time_exceeded = input.build_time_exceeded,
    terminal_time_exceeded = COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded)
FROM input
WHERE si.customer_id = :customerId
  AND (
    NOT input.check_billing_guard
    OR (
      si.product_id IS NOT DISTINCT FROM input.guard_product_id
      AND si.price_id IS NOT DISTINCT FROM input.guard_price_id
    )
  )
  AND ROW(si.is_above_plan, si.is_good_plan, si.plan_usage, si.mau_exceeded, si.storage_exceeded, si.bandwidth_exceeded, si.build_time_exceeded, si.terminal_time_exceeded)
    IS DISTINCT FROM ROW(input.is_above_plan, input.is_good_plan, input.plan_usage, input.mau_exceeded, input.storage_exceeded, input.bandwidth_exceeded, input.build_time_exceeded, COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded))
