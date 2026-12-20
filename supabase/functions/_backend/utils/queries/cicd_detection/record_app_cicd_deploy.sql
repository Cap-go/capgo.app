SELECT public.record_app_cicd_deploy(
  :appId,
  :product,
  :apikeyRbacId::nullable(uuid),
  :provider::nullable(text)
) AS recorded
