UPDATE public.invoice_email_deliveries
SET accepted_recipients = :acceptedRecipients,
    completed_at = CASE WHEN :failed THEN NULL ELSE now() END
WHERE id = :deliveryId
