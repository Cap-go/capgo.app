SELECT pgmq.send_batch(:queueName::text, ARRAY(SELECT jsonb_array_elements(:messages::jsonb))) AS msg_id
