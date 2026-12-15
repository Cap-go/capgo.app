SELECT public.commit_plugin_state_inventory(
  :kind,
  :after::nullable(text),
  :requiredCommitAt::timestamptz,
  :epoch::nullable(text),
  :appIds::text[]
)
