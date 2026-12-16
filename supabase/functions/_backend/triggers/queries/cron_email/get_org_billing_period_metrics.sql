WITH input AS (
  SELECT :orgId::uuid AS org_id, :startDate::date AS start_date
)
SELECT
  metrics.mau,
  metrics.bandwidth,
  metrics.build_time_unit,
  public.get_org_storage_billable_bytes(p_org_id => input.org_id, p_start_date => input.start_date, p_end_date => :endExclusiveDate::date) AS storage
FROM input
CROSS JOIN LATERAL public.get_total_metrics(org_id => input.org_id, start_date => input.start_date, end_date => :endInclusiveDate::date) AS metrics
