use crate::protocol::DeviceSummary;
use idevice::{
    IdeviceService,
    lockdown::LockdownClient,
    provider::{IdeviceProvider, UsbmuxdProvider},
    usbmuxd::{Connection, UsbmuxdAddr, UsbmuxdConnection, UsbmuxdDevice},
};

pub struct ResolvedDevice {
    pub summary: DeviceSummary,
    pub provider: UsbmuxdProvider,
}

fn connection_label(conn: &Connection) -> String {
    match conn {
        Connection::Usb => "usb".to_string(),
        Connection::Network(_) => "network".to_string(),
        Connection::Unknown(other) => other.to_lowercase(),
    }
}

async fn query_device_metadata(provider: &UsbmuxdProvider) -> (Option<String>, Option<String>, Option<String>) {
    let Ok(mut lockdown) = LockdownClient::connect(provider).await else {
        return (None, None, None);
    };

    if let Ok(pairing) = provider.get_pairing_file().await {
        let _ = lockdown.start_session(&pairing).await;
    }

    let name = lockdown
        .get_value(Some("DeviceName"), None)
        .await
        .ok()
        .and_then(|v| v.as_string().map(ToString::to_string));
    let product_type = lockdown
        .get_value(Some("ProductType"), None)
        .await
        .ok()
        .and_then(|v| v.as_string().map(ToString::to_string));
    let ios_version = lockdown
        .get_value(Some("ProductVersion"), None)
        .await
        .ok()
        .and_then(|v| v.as_string().map(ToString::to_string));

    (name, product_type, ios_version)
}

fn device_to_provider(dev: &UsbmuxdDevice) -> Result<UsbmuxdProvider, String> {
    let addr = UsbmuxdAddr::from_env_var()
        .map_err(|e| format!("Failed to resolve usbmuxd socket address: {e}"))?;
    Ok(dev.to_provider(addr, "capgo-ios-resign"))
}

pub async fn list_devices() -> Result<Vec<ResolvedDevice>, String> {
    let mut usbmuxd = UsbmuxdConnection::default()
        .await
        .map_err(|e| format!("Failed to connect to usbmuxd: {e}"))?;
    let raw_devices = usbmuxd
        .get_devices()
        .await
        .map_err(|e| format!("Failed to list iOS devices from usbmuxd: {e}"))?;

    // Prefer USB over Wi-Fi if the same UDID appears on both transports.
    let mut resolved: Vec<ResolvedDevice> = Vec::with_capacity(raw_devices.len());
    for dev in raw_devices {
        let conn = connection_label(&dev.connection_type);
        let provider = device_to_provider(&dev)?;
        let (name, product_type, ios_version) = query_device_metadata(&provider).await;
        let summary = DeviceSummary {
            udid: dev.udid.clone(),
            name,
            product_type,
            ios_version,
            connection: conn,
            device_id: dev.device_id,
        };
        if let Some(existing) = resolved.iter_mut().find(|d| d.summary.udid == summary.udid) {
            if existing.summary.connection != "usb" && summary.connection == "usb" {
                *existing = ResolvedDevice { summary, provider };
            }
        } else {
            resolved.push(ResolvedDevice { summary, provider });
        }
    }

    resolved.sort_by(|a, b| {
        let a_usb = a.summary.connection != "usb";
        let b_usb = b.summary.connection != "usb";
        a_usb.cmp(&b_usb).then_with(|| a.summary.udid.cmp(&b.summary.udid))
    });

    Ok(resolved)
}

pub async fn select_device(udid: Option<&str>) -> Result<ResolvedDevice, (String, String, Option<Vec<DeviceSummary>>)> {
    let devices = list_devices()
        .await
        .map_err(|msg| ("USBMUXD_UNAVAILABLE".to_string(), msg, None))?;

    if devices.is_empty() {
        return Err((
            "NO_DEVICES_FOUND".to_string(),
            "No connected iOS devices found over USB or Wi-Fi.".to_string(),
            Some(Vec::new()),
        ));
    }

    if let Some(wanted) = udid {
        let wanted_trimmed = wanted.trim();
        let summaries: Vec<DeviceSummary> = devices.iter().map(|d| d.summary.clone()).collect();
        return devices
            .into_iter()
            .find(|d| d.summary.udid.eq_ignore_ascii_case(wanted_trimmed))
            .ok_or_else(|| {
                (
                    "DEVICE_NOT_FOUND".to_string(),
                    format!("No connected iOS device matched UDID '{wanted_trimmed}'."),
                    Some(summaries),
                )
            });
    }

    if devices.len() > 1 {
        let summaries: Vec<DeviceSummary> = devices.iter().map(|d| d.summary.clone()).collect();
        return Err((
            "MULTIPLE_DEVICES".to_string(),
            format!(
                "Found {} connected iOS devices. Pass --udid <udid> to choose which device to install on.",
                summaries.len()
            ),
            Some(summaries),
        ));
    }

    Ok(devices.into_iter().next().unwrap())
}
