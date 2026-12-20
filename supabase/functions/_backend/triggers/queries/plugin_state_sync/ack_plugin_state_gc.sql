SELECT public.ack_plugin_state_gc(:leaseToken::uuid, :cursor::nullable(text), :complete::boolean)
