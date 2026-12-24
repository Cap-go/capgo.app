SELECT pgmq.send(:queueName, :message::jsonb) AS msg_id
LIMIT 1
