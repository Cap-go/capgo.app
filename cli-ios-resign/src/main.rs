mod devices;
mod ipa;
mod protocol;
mod resign;

use clap::{Args, Parser, Subcommand};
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

#[derive(Debug, Args)]
struct SharedAuthArgs {
    /// Apple ID email (used strictly locally with Apple servers; never sent to Capgo)
    #[arg(long)]
    apple_id: String,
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
        /// Target iOS device UDID (optional when only one device is connected)
        #[arg(long)]
        udid: Option<String>,
        #[command(flatten)]
        auth: SharedAuthArgs,
    },
    /// Re-sign an IPA locally with a free/paid Apple ID and write the signed IPA to disk
    Resign {
        /// Path to the input .ipa archive or .app bundle
        #[arg(long)]
        ipa: PathBuf,
        /// Destination path for the re-signed .ipa archive
        #[arg(long)]
        output: PathBuf,
        /// Optional device UDID to register on the provisioning profile before signing
        #[arg(long)]
        udid: Option<String>,
        /// Optional device name used when registering --udid
        #[arg(long)]
        device_name: Option<String>,
        #[command(flatten)]
        auth: SharedAuthArgs,
    },
}

fn load_auth_options(shared: SharedAuthArgs) -> Result<AuthOptions, ErrorResponse> {
    let password = read_password_from_stdin_or_env().map_err(|msg| ErrorResponse {
        ok: false,
        error_code: "MISSING_PASSWORD".to_string(),
        message: msg,
        hint: Some(
            "Pass the Apple ID password via stdin JSON or CAPGO_APPLE_ID_PASSWORD.".to_string(),
        ),
        devices: None,
    })?;
    Ok(AuthOptions {
        apple_id: shared.apple_id,
        password,
        anisette_url: shared.anisette_url,
        storage_dir: shared.storage_dir,
        team_id: shared.team_id,
        revoke_oldest_cert: shared.revoke_oldest_cert,
        machine_name: shared.machine_name,
    })
}

fn emit_result<T: serde::Serialize>(result: Result<T, ErrorResponse>) -> ExitCode {
    match result {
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
        Commands::Install { ipa, udid, auth } => match load_auth_options(auth) {
            Ok(opts) => emit_result(run_install(ipa, udid, opts).await),
            Err(err) => {
                emit_json(&err);
                ExitCode::from(2)
            }
        },
        Commands::Resign {
            ipa,
            output,
            udid,
            device_name,
            auth,
        } => match load_auth_options(auth) {
            Ok(opts) => emit_result(run_resign(ipa, output, udid, device_name, opts).await),
            Err(err) => {
                emit_json(&err);
                ExitCode::from(2)
            }
        },
    }
}
