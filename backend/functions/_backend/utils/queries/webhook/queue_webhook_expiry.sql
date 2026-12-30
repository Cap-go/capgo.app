SELECT pgmq.send(:queueName::text, :message::jsonb, '{"webhook_expiry":true}'::jsonb, :delaySeconds::integer) AS msg_id
LIMIT 1
