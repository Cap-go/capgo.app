SELECT app_id, onboarding
FROM public.apps
WHERE onboarding ->> 'created_by_user_id' = :userId
  AND onboarding #>> '{setup,todo_list_version}' IN ('2', '3', '4')
  AND (onboarding #>> '{setup,todo_list_version}' <> '4'
    OR onboarding #>> '{setup,ota_todo_list_version}' = '1')
