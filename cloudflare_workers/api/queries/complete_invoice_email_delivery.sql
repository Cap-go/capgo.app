UPDATE public.invoice_email_deliveries
SET completed_at = now()
WHERE id = :deliveryId
