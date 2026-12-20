SELECT pgmq.send(:queueName::text, :message::jsonb, :delaySeconds::integer) AS msg_id
LIMIT 1
