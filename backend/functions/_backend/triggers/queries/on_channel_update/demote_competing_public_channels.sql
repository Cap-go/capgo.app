UPDATE public.channels
SET public = false
WHERE app_id = :appId
  AND id <> :channelId
  AND public = true
  AND (
    (:demoteIos::boolean AND ios = true)
    OR (:demoteAndroid::boolean AND android = true)
    OR (:demoteElectron::boolean AND electron = true)
  )
