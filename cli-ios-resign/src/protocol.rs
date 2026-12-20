use isideload::auth::apple_account::{TwoFactorCallbackParams, TwoFactorCallbackResponse};
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Write};

pub const PROTOCOL_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSummary {
    pub udid: String,
    pub name: Option<String>,
    pub product_type: Option<String>,
    pub ios_version: Option<String>,
    pub connection: String,
    pub device_id: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    #[serde(rename = "type")]
    pub event_type: &'static str,
    pub stage: &'static str,
    pub percent: u8,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TwoFactorNumberDto {
    pub id: u32,
    pub number_with_dial_code: String,
    pub last_two_digits: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TwoFactorPromptEvent {
    #[serde(rename = "type")]
    pub event_type: &'static str,
    pub sms: bool,
    pub unknown: bool,
    pub selected_number_id: Option<u32>,
    pub last_error: Option<String>,
    pub numbers: Vec<TwoFactorNumberDto>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StdinMessage {
    Credentials {
        password: String,
    },
    TwoFactorResponse {
        action: String,
        #[serde(default)]
        code: Option<String>,
        #[serde(default, rename = "numberId")]
        number_id: Option<u32>,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ErrorResponse {
    pub ok: bool,
    pub error_code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub devices: Option<Vec<DeviceSummary>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionResponse {
    pub ok: bool,
    pub version: &'static str,
    pub protocol_version: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicesResponse {
    pub ok: bool,
    pub devices: Vec<DeviceSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResponse {
    pub ok: bool,
    pub bundle_id: String,
    pub signed_bundle_id: String,
    pub app_name: String,
    pub team_id: String,
    pub team_name: Option<String>,
    pub device_udid: String,
    pub device_name: String,
    pub connection: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResignResponse {
    pub ok: bool,
    pub output_path: String,
    pub bundle_id: String,
    pub signed_bundle_id: String,
    pub app_name: String,
    pub team_id: String,
    pub team_name: Option<String>,
    pub expires_at: String,
}

pub fn emit_json<T: Serialize>(value: &T) {
    let mut stdout = io::stdout().lock();
    if let Ok(line) = serde_json::to_string(value) {
        let _ = writeln!(stdout, "{line}");
        let _ = stdout.flush();
    }
}

pub fn emit_progress(stage: &'static str, percent: u8, message: impl Into<String>) {
    emit_json(&ProgressEvent {
        event_type: "progress",
        stage,
        percent: percent.min(100),
        message: message.into(),
    });
}

pub fn emit_two_factor_prompt(params: &TwoFactorCallbackParams) {
    emit_json(&TwoFactorPromptEvent {
        event_type: "two_factor_required",
        sms: params.sms,
        unknown: params.unknown,
        selected_number_id: params.selected_number_id,
        last_error: params.last_error.clone(),
        numbers: params
            .numbers
            .iter()
            .map(|n| TwoFactorNumberDto {
                id: n.id,
                number_with_dial_code: n.number_with_dial_code.clone(),
                last_two_digits: n.last_two_digits.clone(),
            })
            .collect(),
    });
}

pub fn parse_two_factor_line(line: &str) -> Result<TwoFactorCallbackResponse, String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Ok(TwoFactorCallbackResponse::Abort);
    }

    if trimmed.starts_with('{') {
        let msg: StdinMessage = serde_json::from_str(trimmed)
            .map_err(|e| format!("Invalid two-factor response JSON: {e}"))?;
        return match msg {
            StdinMessage::TwoFactorResponse {
                action,
                code,
                number_id,
            } => match action.as_str() {
                "submit" => {
                    let c = code.unwrap_or_default().trim().to_string();
                    if c.is_empty() {
                        Err("Missing 2FA verification code".to_string())
                    } else {
                        Ok(TwoFactorCallbackResponse::SubmitCode(c))
                    }
                }
                "sms" => {
                    let id = number_id.ok_or_else(|| "Missing numberId for SMS 2FA".to_string())?;
                    Ok(TwoFactorCallbackResponse::SendSms(id))
                }
                "devices" => Ok(TwoFactorCallbackResponse::SendToDevices),
                "resend" => Ok(TwoFactorCallbackResponse::ResendCode),
                "abort" => Ok(TwoFactorCallbackResponse::Abort),
                other => Err(format!("Unknown two-factor action: {other}")),
            },
            StdinMessage::Credentials { .. } => {
                Err("Expected two_factor_response message, received credentials".to_string())
            }
        };
    }

    // Plain-text fallback for manual testing: "d" (devices), "r" (resend), "p<id>" (SMS), "abort", or 6-digit code.
    if trimmed.eq_ignore_ascii_case("abort") {
        return Ok(TwoFactorCallbackResponse::Abort);
    }
    if trimmed == "d" {
        return Ok(TwoFactorCallbackResponse::SendToDevices);
    }
    if trimmed == "r" {
        return Ok(TwoFactorCallbackResponse::ResendCode);
    }
    if let Some(rest) = trimmed.strip_prefix('p')
        && let Ok(id) = rest.parse::<u32>()
    {
        return Ok(TwoFactorCallbackResponse::SendSms(id));
    }

    Ok(TwoFactorCallbackResponse::SubmitCode(trimmed.to_string()))
}

pub fn read_password_from_stdin_or_env() -> Result<String, String> {
    if let Ok(env_pw) = std::env::var("CAPGO_APPLE_ID_PASSWORD")
        && !env_pw.is_empty()
    {
        return Ok(env_pw);
    }

    let mut line = String::new();
    let bytes = io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|e| format!("Failed to read Apple ID password from stdin: {e}"))?;
    if bytes == 0 {
        return Err("Missing Apple ID password (pass via stdin JSON or CAPGO_APPLE_ID_PASSWORD)".to_string());
    }
    let trimmed = line.trim();
    if trimmed.starts_with('{') {
        let msg: StdinMessage = serde_json::from_str(trimmed)
            .map_err(|e| format!("Invalid credentials JSON on stdin: {e}"))?;
        match msg {
            StdinMessage::Credentials { password } if !password.is_empty() => Ok(password),
            _ => Err("Expected non-empty password in credentials JSON".to_string()),
        }
    } else if !trimmed.is_empty() {
        Ok(trimmed.to_string())
    } else {
        Err("Apple ID password cannot be empty".to_string())
    }
}

pub fn redact_secrets(text: &str, secrets: &[&str]) -> String {
    let mut out = text.to_string();
    for secret in secrets {
        if !secret.is_empty() {
            out = out.replace(secret, "[REDACTED]");
        }
    }
    out
}

pub fn classify_error(raw: &str, secrets: &[&str]) -> ErrorResponse {
    let sanitized = redact_secrets(raw, secrets);
    let lower = sanitized.to_lowercase();

    let (code, hint) = if lower.contains("usbmuxd") || lower.contains("connection refused") && lower.contains("27015") {
        (
            "USBMUXD_UNAVAILABLE",
            Some("Connect your iPhone via USB (or pair it for Wi-Fi sync). On Linux install/start `usbmuxd`; on Windows install Apple Devices or iTunes.".to_string()),
        )
    } else if lower.contains("maximum number of certificates") || lower.contains("max_certs") || lower.contains("7460") {
        (
            "MAX_CERTIFICATES_REACHED",
            Some("Your Apple ID reached its development certificate limit (free Apple IDs allow 2). Re-run with `--revoke-oldest-cert` to replace an old development certificate.".to_string()),
        )
    } else if lower.contains("10 app id") || lower.contains("maximum number of app id") || lower.contains("9401") {
        (
            "MAX_APP_IDS_REACHED",
            Some("Free Apple IDs can register at most 10 App IDs per 7-day rolling window. Wait for an older App ID to expire or use a paid Apple Developer account.".to_string()),
        )
    } else if lower.contains("maximum number of installed") || lower.contains("3 apps") || lower.contains("0xe8008015") {
        (
            "MAX_APPS_INSTALLED",
            Some("Free Apple IDs allow at most 3 active sideloaded apps per iPhone. Delete one sideloaded app on the device and retry.".to_string()),
        )
    } else if lower.contains("developer mode") || lower.contains("0xe8008029") {
        (
            "DEVELOPER_MODE_REQUIRED",
            Some("Enable Developer Mode on your iPhone: Settings → Privacy & Security → Developer Mode, then restart the iPhone and retry.".to_string()),
        )
    } else if lower.contains("untrusted") || lower.contains("trust this computer") || lower.contains("pairing") || lower.contains("lockdown") || lower.contains("passcode") {
        (
            "DEVICE_LOCKED_OR_UNTRUSTED",
            Some("Unlock your iPhone, tap 'Trust This Computer' if prompted, and retry.".to_string()),
        )
    } else if lower.contains("anisette") {
        (
            "ANISETTE_ERROR",
            Some("Failed to obtain Anisette authentication headers. Check your internet connection or pass a custom `--anisette-url`.".to_string()),
        )
    } else if lower.contains("abort") && lower.contains("2fa") || lower.contains("aborted") {
        (
            "TWO_FACTOR_ABORTED",
            Some("Two-factor authentication was cancelled.".to_string()),
        )
    } else if lower.contains("incorrect") && (lower.contains("password") || lower.contains("apple id"))
        || lower.contains("-22406")
        || lower.contains("-20101")
        || lower.contains("bad credentials")
    {
        (
            "APPLE_AUTH_FAILED",
            Some("Apple rejected your Apple ID or password. Verify your credentials and ensure 2FA is enabled on your Apple ID.".to_string()),
        )
    } else {
        ("RESIGN_OR_INSTALL_FAILED", None)
    };

    ErrorResponse {
        ok: false,
        error_code: code.to_string(),
        message: sanitized,
        hint,
        devices: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_json_and_plain_two_factor_responses() {
        assert!(matches!(
            parse_two_factor_line(r#"{"type":"two_factor_response","action":"submit","code":"123456"}"#).unwrap(),
            TwoFactorCallbackResponse::SubmitCode(c) if c == "123456"
        ));
        assert!(matches!(
            parse_two_factor_line(r#"{"type":"two_factor_response","action":"sms","numberId":2}"#).unwrap(),
            TwoFactorCallbackResponse::SendSms(2)
        ));
        assert!(matches!(
            parse_two_factor_line(r#"{"type":"two_factor_response","action":"devices"}"#).unwrap(),
            TwoFactorCallbackResponse::SendToDevices
        ));
        assert!(matches!(
            parse_two_factor_line(r#"{"type":"two_factor_response","action":"resend"}"#).unwrap(),
            TwoFactorCallbackResponse::ResendCode
        ));
        assert!(matches!(
            parse_two_factor_line(r#"{"type":"two_factor_response","action":"abort"}"#).unwrap(),
            TwoFactorCallbackResponse::Abort
        ));
        assert!(matches!(
            parse_two_factor_line("654321").unwrap(),
            TwoFactorCallbackResponse::SubmitCode(c) if c == "654321"
        ));
        assert!(matches!(
            parse_two_factor_line("p3").unwrap(),
            TwoFactorCallbackResponse::SendSms(3)
        ));
    }

    #[test]
    fn redacts_secrets_and_classifies_common_free_apple_id_errors() {
        let err = classify_error(
            "Apple returned -22406 bad credentials for SuperSecretPw!",
            &["SuperSecretPw!"],
        );
        assert_eq!(err.error_code, "APPLE_AUTH_FAILED");
        assert!(!err.message.contains("SuperSecretPw!"));
        assert!(err.message.contains("[REDACTED]"));

        let max_certs = classify_error("Error 7460: Maximum number of certificates generated", &[]);
        assert_eq!(max_certs.error_code, "MAX_CERTIFICATES_REACHED");
        assert!(max_certs.hint.unwrap().contains("--revoke-oldest-cert"));

        let max_apps = classify_error("Install failed with 0xe8008015 (3 apps limit)", &[]);
        assert_eq!(max_apps.error_code, "MAX_APPS_INSTALLED");

        let dev_mode = classify_error("Device requires Developer Mode enabled", &[]);
        assert_eq!(dev_mode.error_code, "DEVELOPER_MODE_REQUIRED");
    }
}
