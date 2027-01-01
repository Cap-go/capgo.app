SELECT private.delta_gc_bind_backup(public.delta_gc_begin_delete(:appId, :paths::text[], :leaseMs), :backupId::uuid) AS paths
