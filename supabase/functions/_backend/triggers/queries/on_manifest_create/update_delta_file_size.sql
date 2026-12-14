UPDATE public.delta_files
SET file_size = :fileSize
WHERE id = :id AND file_size = 0
