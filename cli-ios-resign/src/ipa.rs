use plist::Value;
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppBundleMetadata {
    pub bundle_id: String,
    pub app_name: String,
}

fn extract_metadata_from_plist_bytes(bytes: &[u8]) -> Result<AppBundleMetadata, String> {
    let value = Value::from_reader(Cursor::new(bytes))
        .map_err(|e| format!("Failed to parse Info.plist: {e}"))?;
    let dict = value
        .as_dictionary()
        .ok_or_else(|| "Info.plist root is not a dictionary".to_string())?;
    let bundle_id = dict
        .get("CFBundleIdentifier")
        .and_then(Value::as_string)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Info.plist is missing CFBundleIdentifier".to_string())?
        .to_string();
    let app_name = dict
        .get("CFBundleDisplayName")
        .or_else(|| dict.get("CFBundleName"))
        .and_then(Value::as_string)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&bundle_id)
        .to_string();
    Ok(AppBundleMetadata {
        bundle_id,
        app_name,
    })
}

pub fn read_bundle_metadata(path: &Path) -> Result<AppBundleMetadata, String> {
    if path.is_dir() {
        let info_plist = path.join("Info.plist");
        let bytes = std::fs::read(&info_plist)
            .map_err(|e| format!("Failed to read {}: {e}", info_plist.display()))?;
        return extract_metadata_from_plist_bytes(&bytes);
    }

    let file = File::open(path)
        .map_err(|e| format!("Failed to open IPA '{}': {e}", path.display()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("Invalid IPA zip archive '{}': {e}", path.display()))?;

    for idx in 0..archive.len() {
        let mut entry = archive
            .by_index(idx)
            .map_err(|e| format!("Failed to read zip entry {idx}: {e}"))?;
        let name = entry
            .name()
            .map_err(|e| format!("Invalid zip entry name at index {idx}: {e}"))?
            .into_owned();
        let parts: Vec<&str> = name.split('/').collect();
        if parts.len() == 3
            && parts[0] == "Payload"
            && parts[1].ends_with(".app")
            && parts[2] == "Info.plist"
        {
            let mut bytes = Vec::new();
            entry
                .read_to_end(&mut bytes)
                .map_err(|e| format!("Failed to read {name} from IPA: {e}"))?;
            return extract_metadata_from_plist_bytes(&bytes);
        }
    }

    Err(format!(
        "No Payload/*.app/Info.plist found inside '{}'",
        path.display()
    ))
}

/// Packages a signed `.app` directory into a valid `.ipa` zip (`Payload/<App>.app/...`).
pub fn package_app_as_ipa(app_dir: &Path, output_ipa: &Path) -> Result<(), String> {
    let app_name = app_dir
        .file_name()
        .and_then(std::ffi::OsStr::to_str)
        .ok_or_else(|| format!("Invalid app bundle directory '{}'", app_dir.display()))?;
    if !app_name.ends_with(".app") {
        return Err(format!(
            "Expected a .app bundle directory, got '{}'",
            app_dir.display()
        ));
    }

    if let Some(parent) = output_ipa.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create output directory '{}': {e}", parent.display()))?;
    }

    let file = File::create(output_ipa)
        .map_err(|e| format!("Failed to create output IPA '{}': {e}", output_ipa.display()))?;
    let mut writer = ZipWriter::new(file);

    let dir_options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    writer
        .add_directory("Payload/", dir_options)
        .map_err(|e| format!("Failed to add Payload/ directory to IPA: {e}"))?;

    for entry in WalkDir::new(app_dir) {
        let entry = entry.map_err(|e| format!("Failed to walk signed app bundle: {e}"))?;
        let path = entry.path();
        let rel = path
            .strip_prefix(app_dir)
            .map_err(|e| format!("Failed to compute relative path: {e}"))?;
        let zip_rel = if rel.as_os_str().is_empty() {
            format!("Payload/{app_name}/")
        } else {
            let normalized = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            if entry.file_type().is_dir() {
                format!("Payload/{app_name}/{normalized}/")
            } else {
                format!("Payload/{app_name}/{normalized}")
            }
        };

        if entry.file_type().is_dir() {
            writer
                .add_directory(&zip_rel, dir_options)
                .map_err(|e| format!("Failed to write directory '{zip_rel}': {e}"))?;
        } else if entry.file_type().is_symlink() {
            let target = std::fs::read_link(path)
                .map_err(|e| format!("Failed to read symlink '{}': {e}", path.display()))?;
            let target_str = target.to_string_lossy();
            #[cfg(unix)]
            let opts = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Stored)
                .unix_permissions(0o120777);
            #[cfg(not(unix))]
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            writer
                .start_file(&zip_rel, opts)
                .map_err(|e| format!("Failed to start symlink '{zip_rel}': {e}"))?;
            writer
                .write_all(target_str.as_bytes())
                .map_err(|e| format!("Failed to write symlink '{zip_rel}': {e}"))?;
        } else {
            let mut opts =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(meta) = entry.metadata() {
                    opts = opts.unix_permissions(meta.permissions().mode());
                }
            }
            writer
                .start_file(&zip_rel, opts)
                .map_err(|e| format!("Failed to start file '{zip_rel}': {e}"))?;
            let mut f = File::open(path)
                .map_err(|e| format!("Failed to open '{}': {e}", path.display()))?;
            std::io::copy(&mut f, &mut writer)
                .map_err(|e| format!("Failed to copy '{}' into IPA: {e}", path.display()))?;
        }
    }

    writer
        .finish()
        .map_err(|e| format!("Failed to finalize IPA '{}': {e}", output_ipa.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn packages_app_bundle_and_reads_ipa_metadata() {
        let dir = tempdir().unwrap();
        let app_dir = dir.path().join("Sample.app");
        std::fs::create_dir_all(&app_dir).unwrap();
        std::fs::write(
            app_dir.join("Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.example.demo</string>
  <key>CFBundleDisplayName</key><string>Demo App</string>
</dict></plist>"#,
        )
        .unwrap();
        std::fs::write(app_dir.join("Sample"), b"binary").unwrap();

        let ipa_path = dir.path().join("out/Sample.ipa");
        package_app_as_ipa(&app_dir, &ipa_path).unwrap();
        assert!(ipa_path.is_file());

        let meta = read_bundle_metadata(&ipa_path).unwrap();
        assert_eq!(meta.bundle_id, "com.example.demo");
        assert_eq!(meta.app_name, "Demo App");
    }
}
