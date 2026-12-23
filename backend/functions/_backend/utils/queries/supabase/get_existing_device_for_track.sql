SELECT version_name, platform, plugin_version, os_version, version_build, custom_id, is_prod, is_emulator, install_source, default_channel, key_id, country_code
FROM public.devices
WHERE app_id = :appId AND device_id = :deviceId
