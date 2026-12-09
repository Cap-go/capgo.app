use crate::devices::select_device;
use crate::ipa::{package_app_as_ipa, read_bundle_metadata};
use crate::protocol::{
    ErrorResponse, InstallResponse, ResignResponse, classify_error, emit_progress,
    emit_two_factor_prompt, parse_two_factor_line,
};
use chrono::{Duration, Utc};
use isideload::{
    anisette::remote_v3::RemoteV3AnisetteProvider,
    auth::apple_account::{AppleAccount, TwoFactorCallbackParams, TwoFactorCallbackResponse},
    dev::{
        certificates::DevelopmentCertificate, developer_session::DeveloperSession,
        devices::DevicesApi, teams::{DeveloperTeam, TeamsApi},
    },
    sideload::{
        SideloaderBuilder, TeamSelection,
        builder::{ExtensionsBehavior, ExtensionsBehaviorSelection, MaxCertsBehavior},
    },
    util::{
        callbacks::ExtensionsBehaviorCallbackBox,
        device::IdeviceInfo,
        fs_storage::FsStorage,
        keyring_storage::KeyringStorage,
        storage::SideloadingStorage,
    },
};
use rootcause::prelude::*;
use std::io::{self, BufRead};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub struct AuthOptions {
    pub apple_id: String,
    pub password: String,
    pub anisette_url: Option<String>,
    pub storage_dir: Option<PathBuf>,
    pub team_id: Option<String>,
    pub revoke_oldest_cert: bool,
    pub machine_name: String,
}

fn build_storage(storage_dir: Option<&PathBuf>) -> Box<dyn SideloadingStorage> {
    if let Some(dir) = storage_dir {
        let _ = std::fs::create_dir_all(dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        }
        Box::new(FsStorage::new(dir.clone()))
    } else {
        Box::new(KeyringStorage::new("capgo-ios-resign".to_string()))
    }
}

fn build_anisette_provider(
    anisette_url: Option<&str>,
    storage_dir: Option<&PathBuf>,
) -> Result<RemoteV3AnisetteProvider, String> {
    let provider = if let Some(url) = anisette_url.map(str::trim).filter(|s| !s.is_empty()) {
        RemoteV3AnisetteProvider::new(url, build_storage(storage_dir), "capgo-cli".to_string())
            .map_err(|e| format!("Failed to initialize custom Anisette provider '{url}': {e}"))?
    } else {
        RemoteV3AnisetteProvider::default_provider()
            .map_err(|e| format!("Failed to initialize Anisette provider: {e}"))?
            .set_serial_number("capgo-cli".to_string())
    };
    Ok(provider)
}

async fn login_developer_session(opts: &AuthOptions) -> Result<DeveloperSession, ErrorResponse> {
    let secrets = [opts.password.as_str()];
    emit_progress("auth", 5, "Authenticating with Apple ID locally");

    let anisette = build_anisette_provider(opts.anisette_url.as_deref(), opts.storage_dir.as_ref())
        .map_err(|msg| classify_error(&msg, &secrets))?;

    let two_factor_callback = async |params: TwoFactorCallbackParams| -> Result<TwoFactorCallbackResponse, Report> {
        emit_two_factor_prompt(&params);
        let line = tokio::task::spawn_blocking(|| {
            let mut buf = String::new();
            io::stdin()
                .lock()
                .read_line(&mut buf)
                .map(|_| buf)
        })
        .await
        .map_err(|e| report!("Failed to join 2FA stdin reader: {e}"))?
        .map_err(|e| report!("Failed to read 2FA response: {e}"))?;
        parse_two_factor_line(&line).map_err(|msg| report!("{msg}"))
    };

    let mut account = AppleAccount::builder(&opts.apple_id)
        .anisette_provider(anisette)
        .login(&opts.password, two_factor_callback)
        .await
        .map_err(|e| classify_error(&format!("{e}"), &secrets))?;

    emit_progress("auth", 15, "Opening Apple developer session");
    DeveloperSession::from_account(&mut account)
        .await
        .map_err(|e| classify_error(&format!("{e}"), &secrets))
}

async fn resolve_team(
    dev_session: &mut DeveloperSession,
    requested_team_id: Option<&str>,
    secrets: &[&str],
) -> Result<DeveloperTeam, ErrorResponse> {
    let teams = dev_session
        .list_teams()
        .await
        .map_err(|e| classify_error(&format!("Failed to list Apple teams: {e}"), secrets))?;
    if teams.is_empty() {
        return Err(ErrorResponse {
            ok: false,
            error_code: "NO_TEAM_FOUND".to_string(),
            message: "No Apple developer team or free Personal Team was found for this Apple ID."
                .to_string(),
            hint: Some(
                "Sign in once at developer.apple.com or Xcode with this Apple ID if Personal Team provisioning has not been initialized yet."
                    .to_string(),
            ),
            devices: None,
        });
    }

    if let Some(wanted) = requested_team_id.map(str::trim).filter(|s| !s.is_empty()) {
        return teams
            .into_iter()
            .find(|t| t.team_id.eq_ignore_ascii_case(wanted))
            .ok_or_else(|| ErrorResponse {
                ok: false,
                error_code: "TEAM_NOT_FOUND".to_string(),
                message: format!("Apple team '{wanted}' was not found on this Apple ID."),
                hint: None,
                devices: None,
            });
    }

    Ok(teams.into_iter().next().unwrap())
}

async fn revoke_oldest_cert(certs: Vec<DevelopmentCertificate>) -> Result<Option<Vec<String>>, Report> {
    let serials: Vec<String> = certs
        .into_iter()
        .filter_map(|c| c.serial_number)
        .take(1)
        .collect();
    if serials.is_empty() {
        Ok(None)
    } else {
        Ok(Some(serials))
    }
}

pub async fn run_install(
    ipa_path: PathBuf,
    udid: Option<String>,
    auth: AuthOptions,
) -> Result<InstallResponse, ErrorResponse> {
    let secrets = [auth.password.as_str()];

    let original_meta = read_bundle_metadata(&ipa_path).map_err(|msg| ErrorResponse {
        ok: false,
        error_code: "INVALID_IPA".to_string(),
        message: msg,
        hint: Some("Provide a valid iOS .ipa archive or .app bundle.".to_string()),
        devices: None,
    })?;

    emit_progress("device", 2, "Looking for connected iOS device");
    let resolved_device = select_device(udid.as_deref()).await.map_err(|(code, msg, devices)| ErrorResponse {
        ok: false,
        error_code: code,
        message: msg,
        hint: Some("Connect your iPhone over USB (or Wi-Fi sync), unlock it, and tap Trust.".to_string()),
        devices,
    })?;

    let device_info = IdeviceInfo::from_device(&resolved_device.provider)
        .await
        .map_err(|e| classify_error(&format!("{e}"), &secrets))?;

    let mut dev_session = login_developer_session(&auth).await?;
    let team = resolve_team(&mut dev_session, auth.team_id.as_deref(), &secrets).await?;

    emit_progress(
        "signing",
        22,
        format!("Registering device {} with Apple", device_info.name),
    );
    dev_session
        .ensure_device_registered(&team, &device_info.name, &device_info.udid, None)
        .await
        .map_err(|e| classify_error(&format!("{e}"), &secrets))?;

    let max_certs = if auth.revoke_oldest_cert {
        MaxCertsBehavior::Prompt(revoke_oldest_cert)
    } else {
        MaxCertsBehavior::Error
    };

    let mut sideloader = SideloaderBuilder::<_, ExtensionsBehaviorCallbackBox>::new(
        dev_session,
        auth.apple_id.clone(),
    )
    .team_selection(TeamSelection::First)
    .max_certs_behavior(max_certs)
    .extensions_behavior(ExtensionsBehaviorSelection::Fixed(
        ExtensionsBehavior::RegisterAll,
    ))
    .storage(build_storage(auth.storage_dir.as_ref()))
    .machine_name(auth.machine_name.clone())
    .delete_app_after_install(false)
    .build();

    let (signed_app_path, _special) = sideloader
        .sign_app(
            ipa_path,
            Some(team.clone()),
            false,
            Some(|pct: f32| async move {
                let scaled = (25.0 + pct.clamp(0.0, 1.0) * 35.0) as u8;
                emit_progress("signing", scaled, "Re-signing app bundle locally");
            }),
            None,
            Some(&device_info.udid),
        )
        .await
        .map_err(|e| classify_error(&format!("{e}"), &secrets))?;

    let signed_meta = read_bundle_metadata(&signed_app_path).unwrap_or_else(|_| original_meta.clone());

    emit_progress(
        "uploading",
        60,
        format!("Transferring {} to {}", signed_meta.app_name, device_info.name),
    );

    let last_emitted = Arc::new(Mutex::new(60u8));
    let install_result = isideload::sideload::install::install_app(
        &resolved_device.provider,
        &signed_app_path,
        |pct| {
            let mapped = (60.0 + (pct.min(100) as f64) * 0.38) as u8;
            let mut guard = last_emitted.lock().unwrap();
            if mapped >= *guard + 5 || pct >= 100 {
                *guard = mapped;
                let stage = if pct < 70 { "uploading" } else { "installing" };
                let label = if pct < 70 {
                    format!("Uploading app to iPhone ({pct}%)")
                } else {
                    format!("Installing app on iPhone ({pct}%)")
                };
                emit_progress(stage, mapped, label);
            }
        },
    )
    .await;

    let _ = std::fs::remove_dir_all(&signed_app_path);

    install_result.map_err(|e| classify_error(&format!("{e}"), &secrets))?;

    emit_progress("installing", 100, "Installed on iPhone");

    let expires_at = (Utc::now() + Duration::days(7)).to_rfc3339();
    Ok(InstallResponse {
        ok: true,
        bundle_id: original_meta.bundle_id,
        signed_bundle_id: signed_meta.bundle_id,
        app_name: signed_meta.app_name,
        team_id: team.team_id,
        team_name: team.name,
        device_udid: device_info.udid,
        device_name: device_info.name,
        connection: resolved_device.summary.connection,
        expires_at,
    })
}

pub async fn run_resign(
    ipa_path: PathBuf,
    output_path: PathBuf,
    udid: Option<String>,
    device_name: Option<String>,
    auth: AuthOptions,
) -> Result<ResignResponse, ErrorResponse> {
    let secrets = [auth.password.as_str()];

    let original_meta = read_bundle_metadata(&ipa_path).map_err(|msg| ErrorResponse {
        ok: false,
        error_code: "INVALID_IPA".to_string(),
        message: msg,
        hint: Some("Provide a valid iOS .ipa archive or .app bundle.".to_string()),
        devices: None,
    })?;

    let mut dev_session = login_developer_session(&auth).await?;
    let team = resolve_team(&mut dev_session, auth.team_id.as_deref(), &secrets).await?;

    if let Some(ref target_udid) = udid {
        let name = device_name.as_deref().unwrap_or("iPhone");
        emit_progress("signing", 20, format!("Registering device {name} with Apple"));
        dev_session
            .ensure_device_registered(&team, name, target_udid, None)
            .await
            .map_err(|e| classify_error(&format!("{e}"), &secrets))?;
    }

    let max_certs = if auth.revoke_oldest_cert {
        MaxCertsBehavior::Prompt(revoke_oldest_cert)
    } else {
        MaxCertsBehavior::Error
    };

    let mut sideloader = SideloaderBuilder::<_, ExtensionsBehaviorCallbackBox>::new(
        dev_session,
        auth.apple_id.clone(),
    )
    .team_selection(TeamSelection::First)
    .max_certs_behavior(max_certs)
    .extensions_behavior(ExtensionsBehaviorSelection::Fixed(
        ExtensionsBehavior::RegisterAll,
    ))
    .storage(build_storage(auth.storage_dir.as_ref()))
    .machine_name(auth.machine_name.clone())
    .delete_app_after_install(false)
    .build();

    let (signed_app_path, _special) = sideloader
        .sign_app(
            ipa_path,
            Some(team.clone()),
            false,
            Some(|pct: f32| async move {
                let scaled = (25.0 + pct.clamp(0.0, 1.0) * 60.0) as u8;
                emit_progress("signing", scaled, "Re-signing app bundle locally");
            }),
            None,
            udid.as_deref(),
        )
        .await
        .map_err(|e| classify_error(&format!("{e}"), &secrets))?;

    let signed_meta = read_bundle_metadata(&signed_app_path).unwrap_or_else(|_| original_meta.clone());
    emit_progress("signing", 90, "Packaging re-signed IPA");
    let pack_result = package_app_as_ipa(&signed_app_path, &output_path);
    let _ = std::fs::remove_dir_all(&signed_app_path);
    pack_result.map_err(|msg| ErrorResponse {
        ok: false,
        error_code: "PACKAGE_FAILED".to_string(),
        message: msg,
        hint: None,
        devices: None,
    })?;

    emit_progress("signing", 100, "Re-signed IPA written");
    let expires_at = (Utc::now() + Duration::days(7)).to_rfc3339();
    Ok(ResignResponse {
        ok: true,
        output_path: output_path.to_string_lossy().into_owned(),
        bundle_id: original_meta.bundle_id,
        signed_bundle_id: signed_meta.bundle_id,
        app_name: signed_meta.app_name,
        team_id: team.team_id,
        team_name: team.name,
        expires_at,
    })
}
