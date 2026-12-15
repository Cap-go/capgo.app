WITH input AS (
  SELECT
    :ids::bigint[] AS ids,
    :sizes::bigint[] AS sizes
),
locked AS MATERIALIZED (
  SELECT df.id
  FROM public.delta_files AS df
  CROSS JOIN input
  WHERE df.id = ANY(input.ids) AND df.file_size = 0
  ORDER BY df.entry_key
  FOR NO KEY UPDATE
)
UPDATE public.delta_files AS df
SET file_size = v.file_size
FROM input,
  unnest(input.ids, input.sizes) AS v(id, file_size)
INNER JOIN locked ON locked.id = v.id
WHERE df.id = v.id AND df.file_size = 0
