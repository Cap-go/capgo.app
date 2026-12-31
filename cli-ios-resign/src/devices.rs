use crate::protocol::DeviceSummary;
use idevice::{
    IdeviceService,
    lockdown::LockdownClient,
    provider::{IdeviceProvider, UsbmuxdProvider},
    usbmuxd::{Connection, UsbmuxdAddr, UsbmuxdConnection, UsbmuxdDevice},
};
use std::cmp::Ordering;
use std::future::Future;

pub struct ResolvedDevice {
    pub summary: DeviceSummary,
    pub provider: UsbmuxdProvider,
}

fn is_usb(conn: &Connection) -> bool {
    matches!(conn, Connection::Usb)
}

fn connection_label(conn: &Connection) -> String {
    match conn {
        Connection::Usb => "usb".to_string(),
        Connection::Network(_) => "network".to_string(),
        Connection::Unknown(other) => other.to_lowercase(),
    }
}

/// Deduplicates raw usbmuxd device entries by UDID before any lockdown connection is opened,
/// preferring USB over Wi-Fi/network transports when the same UDID is visible on both.
fn deduplicate_raw_devices(raw_devices: Vec<UsbmuxdDevice>) -> Vec<UsbmuxdDevice> {
    let mut deduped: Vec<UsbmuxdDevice> = Vec::with_capacity(raw_devices.len());
    for dev in raw_devices {
        if let Some(existing) = deduped
            .iter_mut()
            .find(|d| d.udid.eq_ignore_ascii_case(&dev.udid))
        {
            if !is_usb(&existing.connection_type) && is_usb(&dev.connection_type) {
                *existing = dev;
            }
        } else {
            deduped.push(dev);
        }
    }
    deduped
}

fn find_raw_device_by_udid(
    devices: &[UsbmuxdDevice],
    wanted_trimmed: &str,
) -> Option<UsbmuxdDevice> {
    devices
        .iter()
        .find(|d| d.udid.eq_ignore_ascii_case(wanted_trimmed))
        .cloned()
}

fn compare_device_order(a_conn: &str, a_udid: &str, b_conn: &str, b_udid: &str) -> Ordering {
    let a_non_usb = a_conn != "usb";
    let b_non_usb = b_conn != "usb";
    a_non_usb.cmp(&b_non_usb).then_with(|| a_udid.cmp(b_udid))
}

fn sort_resolved_devices(resolved: &mut [ResolvedDevice]) {
    resolved.sort_by(|a, b| {
        compare_device_order(
            &a.summary.connection,
            &a.summary.udid,
            &b.summary.connection,
            &b.summary.udid,
        )
    });
}

fn extract_string_field(dict: &plist::Dictionary, key: &str) -> Option<String> {
    dict.get(key)
        .and_then(plist::Value::as_string)
        .map(ToString::to_string)
}

fn parse_metadata_from_root_value(
    value: &plist::Value,
) -> (Option<String>, Option<String>, Option<String>) {
    let Some(dict) = value.as_dictionary() else {
        return (None, None, None);
    };
    (
        extract_string_field(dict, "DeviceName"),
        extract_string_field(dict, "ProductType"),
        extract_string_field(dict, "ProductVersion"),
    )
}

trait LockdownValueSource {
    async fn fetch_value(&mut self, key: Option<&str>) -> Option<plist::Value>;
}

impl LockdownValueSource for LockdownClient {
    async fn fetch_value(&mut self, key: Option<&str>) -> Option<plist::Value> {
        self.get_value(key, None).await.ok()
    }
}

async fn fetch_device_metadata<S: LockdownValueSource>(
    source: &mut S,
) -> (Option<String>, Option<String>, Option<String>) {
    let (mut name, mut product_type, mut ios_version) = match source.fetch_value(None).await {
        Some(root) => parse_metadata_from_root_value(&root),
        None => (None, None, None),
    };

    if name.is_none() {
        name = source
            .fetch_value(Some("DeviceName"))
            .await
            .and_then(|v| v.as_string().map(ToString::to_string));
    }
    if product_type.is_none() {
        product_type = source
            .fetch_value(Some("ProductType"))
            .await
            .and_then(|v| v.as_string().map(ToString::to_string));
    }
    if ios_version.is_none() {
        ios_version = source
            .fetch_value(Some("ProductVersion"))
            .await
            .and_then(|v| v.as_string().map(ToString::to_string));
    }

    (name, product_type, ios_version)
}

async fn query_device_metadata(
    provider: &UsbmuxdProvider,
) -> (Option<String>, Option<String>, Option<String>) {
    let Ok(mut lockdown) = LockdownClient::connect(provider).await else {
        return (None, None, None);
    };

    if let Ok(pairing) = provider.get_pairing_file().await {
        let _ = lockdown.start_session(&pairing).await;
    }

    fetch_device_metadata(&mut lockdown).await
}

async fn resolve_single_device(dev: UsbmuxdDevice, addr: UsbmuxdAddr) -> ResolvedDevice {
    let conn = connection_label(&dev.connection_type);
    let provider = dev.to_provider(addr, "capgo-ios-resign");
    let (name, product_type, ios_version) = query_device_metadata(&provider).await;
    let summary = DeviceSummary {
        udid: dev.udid,
        name,
        product_type,
        ios_version,
        connection: conn,
        device_id: dev.device_id,
    };
    ResolvedDevice { summary, provider }
}

async fn resolve_devices_concurrently<F, Fut>(
    deduped: Vec<UsbmuxdDevice>,
    resolver: F,
) -> Result<Vec<ResolvedDevice>, String>
where
    F: Fn(UsbmuxdDevice) -> Fut + Clone + Send + 'static,
    Fut: Future<Output = ResolvedDevice> + Send + 'static,
{
    if deduped.is_empty() {
        return Ok(Vec::new());
    }

    let mut resolved = if deduped.len() == 1 {
        let dev = deduped.into_iter().next().unwrap();
        vec![resolver(dev).await]
    } else {
        let mut join_set = tokio::task::JoinSet::new();
        for dev in deduped {
            let resolver = resolver.clone();
            join_set.spawn(async move { resolver(dev).await });
        }
        let mut results = Vec::with_capacity(join_set.len());
        while let Some(joined) = join_set.join_next().await {
            let device =
                joined.map_err(|e| format!("Failed to join device metadata task: {e}"))?;
            results.push(device);
        }
        results
    };

    sort_resolved_devices(&mut resolved);
    Ok(resolved)
}

async fn resolve_deduped_devices(
    deduped: Vec<UsbmuxdDevice>,
) -> Result<Vec<ResolvedDevice>, String> {
    if deduped.is_empty() {
        return Ok(Vec::new());
    }

    let addr = UsbmuxdAddr::from_env_var()
        .map_err(|e| format!("Failed to resolve usbmuxd socket address: {e}"))?;
    resolve_devices_concurrently(deduped, move |dev| resolve_single_device(dev, addr.clone()))
        .await
}

async fn list_raw_devices() -> Result<Vec<UsbmuxdDevice>, String> {
    let mut usbmuxd = UsbmuxdConnection::default()
        .await
        .map_err(|e| format!("Failed to connect to usbmuxd: {e}"))?;
    usbmuxd
        .get_devices()
        .await
        .map_err(|e| format!("Failed to list iOS devices from usbmuxd: {e}"))
}

pub async fn list_devices() -> Result<Vec<ResolvedDevice>, String> {
    let raw_devices = list_raw_devices().await?;
    let deduped = deduplicate_raw_devices(raw_devices);
    resolve_deduped_devices(deduped).await
}

async fn select_device_with<F, Fut>(
    raw_devices: Vec<UsbmuxdDevice>,
    udid: Option<&str>,
    mut resolve_fn: F,
) -> Result<ResolvedDevice, (String, String, Option<Vec<DeviceSummary>>)>
where
    F: FnMut(Vec<UsbmuxdDevice>) -> Fut,
    Fut: Future<Output = Result<Vec<ResolvedDevice>, String>>,
{
    let deduped = deduplicate_raw_devices(raw_devices);

    if deduped.is_empty() {
        return Err((
            "NO_DEVICES_FOUND".to_string(),
            "No connected iOS devices found over USB or Wi-Fi.".to_string(),
            Some(Vec::new()),
        ));
    }

    if let Some(wanted) = udid {
        let wanted_trimmed = wanted.trim();
        if let Some(matched) = find_raw_device_by_udid(&deduped, wanted_trimmed) {
            let devices = resolve_fn(vec![matched])
                .await
                .map_err(|msg| ("USBMUXD_UNAVAILABLE".to_string(), msg, None))?;
            return devices.into_iter().next().ok_or_else(|| {
                (
                    "DEVICE_NOT_FOUND".to_string(),
                    format!("No connected iOS device matched UDID '{wanted_trimmed}'."),
                    Some(Vec::new()),
                )
            });
        }

        let devices = resolve_fn(deduped)
            .await
            .map_err(|msg| ("USBMUXD_UNAVAILABLE".to_string(), msg, None))?;
        let summaries: Vec<DeviceSummary> = devices.into_iter().map(|d| d.summary).collect();
        return Err((
            "DEVICE_NOT_FOUND".to_string(),
            format!("No connected iOS device matched UDID '{wanted_trimmed}'."),
            Some(summaries),
        ));
    }

    let devices = resolve_fn(deduped)
        .await
        .map_err(|msg| ("USBMUXD_UNAVAILABLE".to_string(), msg, None))?;

    if devices.len() > 1 {
        let summaries: Vec<DeviceSummary> = devices.into_iter().map(|d| d.summary).collect();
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

pub async fn select_device(
    udid: Option<&str>,
) -> Result<ResolvedDevice, (String, String, Option<Vec<DeviceSummary>>)> {
    let raw_devices = list_raw_devices()
        .await
        .map_err(|msg| ("USBMUXD_UNAVAILABLE".to_string(), msg, None))?;
    select_device_with(raw_devices, udid, resolve_deduped_devices).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::net::{IpAddr, Ipv4Addr};
    use std::sync::{Arc, Mutex};

    fn make_raw_device(udid: &str, connection_type: Connection, device_id: u32) -> UsbmuxdDevice {
        UsbmuxdDevice {
            connection_type,
            udid: udid.to_string(),
            device_id,
        }
    }

    fn make_resolved_device(dev: &UsbmuxdDevice, name: &str) -> ResolvedDevice {
        let addr = UsbmuxdAddr::TcpSocket(std::net::SocketAddr::new(
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            27015,
        ));
        let provider = dev.to_provider(addr, "capgo-ios-resign-test");
        let summary = DeviceSummary {
            udid: dev.udid.clone(),
            name: Some(name.to_string()),
            product_type: Some("iPhone16,1".to_string()),
            ios_version: Some("18.2".to_string()),
            connection: connection_label(&dev.connection_type),
            device_id: dev.device_id,
        };
        ResolvedDevice { summary, provider }
    }

    #[test]
    fn deduplicates_raw_devices_preferring_usb_over_wifi_before_querying() {
        let wifi_ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42));
        let raw = vec![
            make_raw_device("UDID-A", Connection::Network(wifi_ip), 10),
            make_raw_device("UDID-B", Connection::Network(wifi_ip), 11),
            make_raw_device("UDID-A", Connection::Usb, 12),
            make_raw_device("UDID-C", Connection::Usb, 13),
            make_raw_device("UDID-C", Connection::Network(wifi_ip), 14),
        ];

        let deduped = deduplicate_raw_devices(raw);
        assert_eq!(deduped.len(), 3);

        let a = deduped.iter().find(|d| d.udid == "UDID-A").unwrap();
        assert!(matches!(a.connection_type, Connection::Usb));
        assert_eq!(a.device_id, 12);

        let b = deduped.iter().find(|d| d.udid == "UDID-B").unwrap();
        assert!(matches!(b.connection_type, Connection::Network(_)));
        assert_eq!(b.device_id, 11);

        let c = deduped.iter().find(|d| d.udid == "UDID-C").unwrap();
        assert!(matches!(c.connection_type, Connection::Usb));
        assert_eq!(c.device_id, 13);
    }

    #[tokio::test]
    async fn select_device_queries_only_matching_udid_and_prefers_usb() {
        let wifi_ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50));
        let raw = vec![
            make_raw_device("UDID-OTHER-WIFI", Connection::Network(wifi_ip), 1),
            make_raw_device("UDID-TARGET", Connection::Network(wifi_ip), 2),
            make_raw_device("UDID-TARGET", Connection::Usb, 3),
            make_raw_device("UDID-OTHER-USB", Connection::Usb, 4),
        ];

        let queried: Arc<Mutex<Vec<(String, u32)>>> = Arc::new(Mutex::new(Vec::new()));
        let queried_clone = Arc::clone(&queried);

        let selected = select_device_with(raw, Some("  udid-target  "), move |batch| {
            let queried_clone = Arc::clone(&queried_clone);
            async move {
                let mut guard = queried_clone.lock().unwrap();
                for d in &batch {
                    guard.push((d.udid.clone(), d.device_id));
                }
                Ok(batch
                    .iter()
                    .map(|d| make_resolved_device(d, "Target iPhone"))
                    .collect())
            }
        })
        .await
        .unwrap();

        assert_eq!(selected.summary.udid, "UDID-TARGET");
        assert_eq!(selected.summary.connection, "usb");
        assert_eq!(selected.summary.device_id, 3);
        assert_eq!(
            *queried.lock().unwrap(),
            vec![("UDID-TARGET".to_string(), 3)]
        );
    }

    #[tokio::test]
    async fn select_device_miss_falls_back_to_all_deduped_devices_for_error_payload() {
        let wifi_ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 51));
        let raw = vec![
            make_raw_device("UDID-WIFI", Connection::Network(wifi_ip), 1),
            make_raw_device("UDID-USB", Connection::Network(wifi_ip), 2),
            make_raw_device("UDID-USB", Connection::Usb, 3),
        ];

        let queried: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let queried_clone = Arc::clone(&queried);

        let err = select_device_with(raw, Some("UDID-MISSING"), move |batch| {
            let queried_clone = Arc::clone(&queried_clone);
            async move {
                let mut guard = queried_clone.lock().unwrap();
                for d in &batch {
                    guard.push(d.udid.clone());
                }
                let mut resolved: Vec<ResolvedDevice> = batch
                    .iter()
                    .map(|d| make_resolved_device(d, &format!("Phone {}", d.udid)))
                    .collect();
                sort_resolved_devices(&mut resolved);
                Ok(resolved)
            }
        })
        .await
        .err()
        .unwrap();

        assert_eq!(err.0, "DEVICE_NOT_FOUND");
        assert!(err.1.contains("UDID-MISSING"));
        let summaries = err.2.unwrap();
        assert_eq!(summaries.len(), 2);
        assert_eq!(summaries[0].udid, "UDID-USB");
        assert_eq!(summaries[0].connection, "usb");
        assert_eq!(summaries[1].udid, "UDID-WIFI");
        assert_eq!(summaries[1].connection, "network");
        assert_eq!(queried.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn concurrent_resolution_preserves_deterministic_usb_then_udid_sort_order() {
        let wifi_ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 60));
        let deduped = vec![
            make_raw_device("UDID-Z", Connection::Network(wifi_ip), 1),
            make_raw_device("UDID-B", Connection::Usb, 2),
            make_raw_device("UDID-A", Connection::Network(wifi_ip), 3),
            make_raw_device("UDID-A-USB", Connection::Usb, 4),
        ];

        let resolved = resolve_devices_concurrently(deduped, |dev| async move {
            // Yield different numbers of times so tasks finish out of input order.
            for _ in 0..(5 - dev.device_id) {
                tokio::task::yield_now().await;
            }
            make_resolved_device(&dev, &dev.udid)
        })
        .await
        .unwrap();

        let ordered: Vec<(&str, &str)> = resolved
            .iter()
            .map(|d| (d.summary.connection.as_str(), d.summary.udid.as_str()))
            .collect();
        assert_eq!(
            ordered,
            vec![
                ("usb", "UDID-A-USB"),
                ("usb", "UDID-B"),
                ("network", "UDID-A"),
                ("network", "UDID-Z"),
            ]
        );
    }

    struct MockLockdown {
        root: Option<plist::Value>,
        keys: HashMap<String, plist::Value>,
        calls: Vec<Option<String>>,
    }

    impl LockdownValueSource for MockLockdown {
        async fn fetch_value(&mut self, key: Option<&str>) -> Option<plist::Value> {
            self.calls.push(key.map(ToString::to_string));
            match key {
                None => self.root.clone(),
                Some(k) => self.keys.get(k).cloned(),
            }
        }
    }

    #[tokio::test]
    async fn fetch_device_metadata_reads_all_fields_from_single_root_dict_call() {
        let mut dict = plist::Dictionary::new();
        dict.insert("DeviceName".into(), plist::Value::String("Test iPhone".into()));
        dict.insert("ProductType".into(), plist::Value::String("iPhone17,1".into()));
        dict.insert("ProductVersion".into(), plist::Value::String("18.4".into()));

        let mut mock = MockLockdown {
            root: Some(plist::Value::Dictionary(dict)),
            keys: HashMap::new(),
            calls: Vec::new(),
        };

        let (name, product, version) = fetch_device_metadata(&mut mock).await;
        assert_eq!(name.as_deref(), Some("Test iPhone"));
        assert_eq!(product.as_deref(), Some("iPhone17,1"));
        assert_eq!(version.as_deref(), Some("18.4"));
        assert_eq!(mock.calls, vec![None]);
    }

    #[tokio::test]
    async fn fetch_device_metadata_falls_back_only_for_missing_keys() {
        let mut dict = plist::Dictionary::new();
        dict.insert("DeviceName".into(), plist::Value::String("Partial iPhone".into()));

        let mut keys = HashMap::new();
        keys.insert("ProductType".into(), plist::Value::String("iPhone15,2".into()));
        keys.insert("ProductVersion".into(), plist::Value::String("17.6".into()));

        let mut mock = MockLockdown {
            root: Some(plist::Value::Dictionary(dict)),
            keys,
            calls: Vec::new(),
        };

        let (name, product, version) = fetch_device_metadata(&mut mock).await;
        assert_eq!(name.as_deref(), Some("Partial iPhone"));
        assert_eq!(product.as_deref(), Some("iPhone15,2"));
        assert_eq!(version.as_deref(), Some("17.6"));
        assert_eq!(
            mock.calls,
            vec![
                None,
                Some("ProductType".to_string()),
                Some("ProductVersion".to_string()),
            ]
        );
    }

    #[tokio::test]
    async fn fetch_device_metadata_falls_back_when_root_call_fails() {
        let mut keys = HashMap::new();
        keys.insert("DeviceName".into(), plist::Value::String("Fallback iPhone".into()));
        keys.insert("ProductType".into(), plist::Value::String("iPhone14,3".into()));
        keys.insert("ProductVersion".into(), plist::Value::String("16.7".into()));

        let mut mock = MockLockdown {
            root: None,
            keys,
            calls: Vec::new(),
        };

        let (name, product, version) = fetch_device_metadata(&mut mock).await;
        assert_eq!(name.as_deref(), Some("Fallback iPhone"));
        assert_eq!(product.as_deref(), Some("iPhone14,3"));
        assert_eq!(version.as_deref(), Some("16.7"));
        assert_eq!(
            mock.calls,
            vec![
                None,
                Some("DeviceName".to_string()),
                Some("ProductType".to_string()),
                Some("ProductVersion".to_string()),
            ]
        );
    }

    #[tokio::test]
    async fn select_device_without_udid_handles_empty_single_deduped_and_multiple() {
        let wifi_ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 70));

        let empty_err = select_device_with(Vec::new(), None, |_| async {
            panic!("should not query lockdown when no raw devices exist");
        })
        .await
        .err()
        .unwrap();
        assert_eq!(empty_err.0, "NO_DEVICES_FOUND");
        assert_eq!(empty_err.2, Some(Vec::new()));

        // Same UDID on Wi-Fi + USB should deduplicate to a single USB device and succeed without --udid
        let single_dup = vec![
            make_raw_device("UDID-SOLO", Connection::Network(wifi_ip), 1),
            make_raw_device("UDID-SOLO", Connection::Usb, 2),
        ];
        let solo = select_device_with(single_dup, None, |batch| async move {
            assert_eq!(batch.len(), 1);
            assert!(matches!(batch[0].connection_type, Connection::Usb));
            Ok(vec![make_resolved_device(&batch[0], "Solo iPhone")])
        })
        .await
        .unwrap();
        assert_eq!(solo.summary.udid, "UDID-SOLO");
        assert_eq!(solo.summary.connection, "usb");

        let multi = vec![
            make_raw_device("UDID-WIFI", Connection::Network(wifi_ip), 1),
            make_raw_device("UDID-USB", Connection::Usb, 2),
        ];
        let multi_err = select_device_with(multi, None, |batch| async move {
            let mut resolved: Vec<ResolvedDevice> = batch
                .iter()
                .map(|d| make_resolved_device(d, &d.udid))
                .collect();
            sort_resolved_devices(&mut resolved);
            Ok(resolved)
        })
        .await
        .err()
        .unwrap();
        assert_eq!(multi_err.0, "MULTIPLE_DEVICES");
        let summaries = multi_err.2.unwrap();
        assert_eq!(summaries.len(), 2);
        assert_eq!(summaries[0].udid, "UDID-USB");
        assert_eq!(summaries[1].udid, "UDID-WIFI");
    }
}
