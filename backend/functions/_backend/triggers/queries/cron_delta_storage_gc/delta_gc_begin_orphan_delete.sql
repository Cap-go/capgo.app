SELECT private.delta_gc_bind_backup(public.delta_gc_begin_orphan_delete(:prefix, :paths::text[], :leaseMs), :backupId::uuid) AS paths
