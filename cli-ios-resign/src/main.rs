mod devices;
mod ipa;
mod protocol;
mod resign;

use clap::{Parser, Subcommand};
use protocol::{
    DevicesResponse, ErrorResponse, PROTOCOL_VERSION, VersionResponse, emit_json,
    read_password_from_stdin_or_env,
};
use resign::{AuthOptions, run_install, run_resign};
use std::path::PathBuf;
use std::process::ExitCode;

#[derive(Debug, Parser)]
#[command(
    name = "capgo-ios-resign",
    version,
    about = "Local iOS IPA re-signing and USB/Wi-Fi installer helper for @capgo/cli"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Print helper version and JSON protocol version
    Version,
    /// List connected iOS devices over USB and Wi-Fi (usbmuxd)
    Devices,
    /// Re-sign an unsigned or existing IPA with a free/paid Apple ID and install it onto a connected iPhone
    Install {
        /// Path to the .ipa archive or .app bundle
        #[arg(long)]
        ipa: PathBuf,
        /// Apple ID email (used strictly locally with Apple servers; never sent to Capgo)
        #[arg(long)]
        apple_id: String,
        /// Target iOS device UDID (optional when only one device is connected)
        #[arg(long)]
        udid: Option<String>,
        /// Apple team ID to use when the Apple ID belongs to multiple teams
        #[arg(long)]
        team_id: Option<String>,
        /// Custom Anisette v3 server URL (optional)
        #[arg(long)]
        anisette_url: Option<String>,
        /// Directory for storing development certificates/state instead of the OS keyring
        #[arg(long)]
        storage_dir: Option<PathBuf>,
        /// Automatically revoke the oldest development certificate if Apple's certificate limit is reached
        #[arg(long, default_value_t = false)]
        revoke_oldest_cert: bool,
        /// Machine name recorded on generated Apple development certificates
        #[arg(long, default_value = "Capgo CLI")]
        machine_name: String,
    },
    /// Re-sign an IPA locally with a free/paid Apple ID and write the signed IPA to disk
    Resign {
        /// Path to the input .ipa archive or .app bundle
        #[arg(long)]
        ipa: PathBuf,
        /// Destination path for the re-signed .ipa archive
        #[arg(long)]
        output: PathBuf,
        /// Apple ID email (used strictly locally with Apple servers; never sent to Capgo)
        #[arg(long)]
        apple_id: String,
        /// Optional device UDID to register on the provisioning profile before signing
        #[arg(long)]
        udid: Option<String>,
        /// Optional device name used when registering --udid
        #[arg(long)]
        device_name: Option<String>,
        /// Apple team ID to use when the Apple ID belongs to multiple teams
        #[arg(long)]
        team_id: Option<String>,
        /// Custom Anisette v3 server URL (optional)
        #[arg(long)]
        anisette_url: Option<String>,
        /// Directory for storing development certificates/state instead of the OS keyring
        #[arg(long)]
        storage_dir: Option<PathBuf>,
        /// Automatically revoke the oldest development certificate if Apple's certificate limit is reached
        #[arg(long, default_value_t = false)]
        revoke_oldest_cert: bool,
        /// Machine name recorded on generated Apple development certificates
        #[arg(long, default_value = "Capgo CLI")]
        machine_name: String,
    },
}

#[tokio::main]
async fn main() -> ExitCode {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let _ = isideload::init();

    let cli = match Cli::try_parse() {
        Ok(c) => c,
        Err(e) => {
            if e.kind() == clap::error::ErrorKind::DisplayHelp
                || e.kind() == clap::error::ErrorKind::DisplayVersion
            {
                let _ = e.print();
                return ExitCode::SUCCESS;
            }
            emit_json(&ErrorResponse {
                ok: false,
                error_code: "INVALID_ARGS".to_string(),
                message: e.to_string().trim().to_string(),
                hint: None,
                devices: None,
            });
            return ExitCode::from(2);
        }
    };

    match cli.command {
        Commands::Version => {
            emit_json(&VersionResponse {
                ok: true,
                version: env!("CARGO_PKG_VERSION"),
                protocol_version: PROTOCOL_VERSION,
            });
            ExitCode::SUCCESS
        }
        Commands::Devices => match devices::list_devices().await {
            Ok(list) => {
                emit_json(&DevicesResponse {
                    ok: true,
                    devices: list.into_iter().map(|d| d.summary).collect(),
                });
                ExitCode::SUCCESS
            }
            Err(msg) => {
                emit_json(&protocol::classify_error(&msg, &[]));
                ExitCode::FAILURE
            }
        },
        Commands::Install {
            ipa,
            apple_id,
            udid,
            team_id,
            anisette_url,
            storage_dir,
            revoke_oldest_cert,
            machine_name,
        } => {
            let password = match read_password_from_stdin_or_env() {
                Ok(pw) => pw,
                Err(msg) => {
                    emit_json(&ErrorResponse {
                        ok: false,
                        error_code: "MISSING_PASSWORD".to_string(),
                        message: msg,
                        hint: Some(
                            "Pass the Apple ID password via stdin JSON or CAPGO_APPLE_ID_PASSWORD."
                                .to_string(),
                        ),
                        devices: None,
                    });
                    return ExitCode::from(2);
                }
            };
            let auth = AuthOptions {
                apple_id,
                password,
                anisette_url,
                storage_dir,
                team_id,
                revoke_oldest_cert,
                machine_name,
            };
            match run_install(ipa, udid, auth).await {
                Ok(resp) => {
                    emit_json(&resp);
                    ExitCode::SUCCESS
                }
                Err(err) => {
                    emit_json(&err);
                    ExitCode::FAILURE
                }
            }
        }
        Commands::Resign {
            ipa,
            output,
            apple_id,
            udid,
            device_name,
            team_id,
            anisette_url,
            storage_dir,
            revoke_oldest_cert,
            machine_name,
        } => {
            let password = match read_password_from_stdin_or_env() {
                Ok(pw) => pw,
                Err(msg) => {
                    emit_json(&ErrorResponse {
                        ok: false,
                        error_code: "MISSING_PASSWORD".to_string(),
                        message: msg,
                        hint: Some(
                            "Pass the Apple ID password via stdin JSON or CAPGO_APPLE_ID_PASSWORD."
                                .to_string(),
                        ),
                        devices: None,
                    });
                    return ExitCode::from(2);
                }
            };
            let auth = AuthOptions {
                apple_id,
                password,
                anisette_url,
                storage_dir,
                team_id,
                revoke_oldest_cert,
                machine_name,
            };
            match run_resign(ipa, output, udid, device_name, auth).await {
                Ok(resp) => {
                    emit_json(&resp);
                    ExitCode::SUCCESS
                }
                Err(err) => {
                    emit_json(&err);
                    ExitCode::FAILURE
                }
            }
        }
    }
}
