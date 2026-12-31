use plist::Value;
use std::fs::File;
use std::io::{BufReader, BufWriter, Cursor, Read, Write};
use std::path::Path;
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const IO_BUFFER_SIZE: usize = 256 * 1024;
const METADATA_READ_BUFFER_SIZE: usize = 64 * 1024;

/// Mobile bundle extensions that are already compressed; re-deflating them wastes CPU
/// with negligible size reduction.
const PRECOMPRESSED_EXTENSIONS: &[&str] = &[
    "car", "png", "jpg", "jpeg", "webp", "heic", "heif", "gif", "mp4", "mov", "m4v", "mp3",
    "m4a", "aac", "ogg", "opus", "woff2", "zip", "gz", "br", "zst", "pdf", "7z", "xz", "bz2",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppBundleMetadata {
    pub bundle_id: String,
    pub app_name: String,
}

fn should_store_uncompressed(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(std::ffi::OsStr::to_str) else {
        return false;
    };
    PRECOMPRESSED_EXTENSIONS
        .iter()
        .any(|candidate| ext.eq_ignore_ascii_case(candidate))
}

fn is_top_level_app_info_plist(name: &str) -> bool {
    let mut parts = name.split('/');
    matches!(
        (parts.next(), parts.next(), parts.next(), parts.next()),
        (Some("Payload"), Some(app), Some("Info.plist"), None) if app.ends_with(".app")
    )
}

fn copy_with_buf(
    reader: &mut impl Read,
    writer: &mut impl Write,
    buf: &mut [u8],
) -> std::io::Result<u64> {
    let mut total = 0u64;
    loop {
        match reader.read(buf) {
            Ok(0) => return Ok(total),
            Ok(n) => {
                writer.write_all(&buf[..n])?;
                total += n as u64;
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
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
    let reader = BufReader::with_capacity(METADATA_READ_BUFFER_SIZE, file);
    let mut archive = ZipArchive::new(reader)
        .map_err(|e| format!("Invalid IPA zip archive '{}': {e}", path.display()))?;

    let mut target_name: Option<String> = None;
    for (idx, name_res) in archive.file_names().enumerate() {
        let name =
            name_res.map_err(|e| format!("Invalid zip entry name at index {idx}: {e}"))?;
        if is_top_level_app_info_plist(&name) {
            target_name = Some(name.into_owned());
            break;
        }
    }

    let Some(name) = target_name else {
        return Err(format!(
            "No Payload/*.app/Info.plist found inside '{}'",
            path.display()
        ));
    };

    let mut entry = archive
        .by_name(&name)
        .map_err(|e| format!("Failed to read {name} from IPA: {e}"))?;
    let mut bytes = Vec::with_capacity(entry.size().min(1024 * 1024) as usize);
    entry
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Failed to read {name} from IPA: {e}"))?;
    extract_metadata_from_plist_bytes(&bytes)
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
    let buffered = BufWriter::with_capacity(IO_BUFFER_SIZE, file);
    let mut writer = ZipWriter::new(buffered);
    let mut copy_buf = vec![0u8; IO_BUFFER_SIZE];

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
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            writer
                .add_symlink(&zip_rel, target_str.as_ref(), opts)
                .map_err(|e| format!("Failed to write symlink '{zip_rel}': {e}"))?;
        } else {
            let mut opts = if should_store_uncompressed(path) {
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored)
            } else {
                SimpleFileOptions::default()
                    .compression_method(CompressionMethod::Deflated)
                    .compression_level(Some(1))
            };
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
            copy_with_buf(&mut f, &mut writer, &mut copy_buf)
                .map_err(|e| format!("Failed to copy '{}' into IPA: {e}", path.display()))?;
        }
    }

    let mut buffered = writer
        .finish()
        .map_err(|e| format!("Failed to finalize IPA '{}': {e}", output_ipa.display()))?;
    buffered
        .flush()
        .map_err(|e| format!("Failed to flush IPA '{}': {e}", output_ipa.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const SAMPLE_INFO_PLIST: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.example.demo</string>
  <key>CFBundleDisplayName</key><string>Demo App</string>
</dict></plist>"#;

    #[test]
    fn packages_app_bundle_and_reads_ipa_metadata() {
        let dir = tempdir().unwrap();
        let app_dir = dir.path().join("Sample.app");
        std::fs::create_dir_all(&app_dir).unwrap();
        std::fs::write(app_dir.join("Info.plist"), SAMPLE_INFO_PLIST).unwrap();
        std::fs::write(app_dir.join("Sample"), b"binary").unwrap();

        let ipa_path = dir.path().join("out/Sample.ipa");
        package_app_as_ipa(&app_dir, &ipa_path).unwrap();
        assert!(ipa_path.is_file());

        let meta = read_bundle_metadata(&ipa_path).unwrap();
        assert_eq!(meta.bundle_id, "com.example.demo");
        assert_eq!(meta.app_name, "Demo App");
    }

    #[test]
    fn stores_precompressed_extensions_case_insensitively_and_deflates_others() {
        let dir = tempdir().unwrap();
        let app_dir = dir.path().join("Media.app");
        std::fs::create_dir_all(app_dir.join("assets")).unwrap();
        std::fs::write(app_dir.join("Info.plist"), SAMPLE_INFO_PLIST).unwrap();

        let payload = vec![b'A'; 4096];
        let precompressed_files = [
            "assets/Assets.car",
            "assets/Hero.PNG",
            "assets/photo.JpEg",
            "assets/clip.MP4",
            "assets/font.woff2",
            "assets/doc.PDF",
            "assets/archive.zst",
            "assets/data.7z",
            "assets/audio.OPUS",
        ];
        for rel in precompressed_files {
            std::fs::write(app_dir.join(rel), &payload).unwrap();
        }

        let compressible_files = [
            "Media",
            "assets/app.js",
            "assets/Localizable.strings",
            "assets/config.json",
        ];
        for rel in compressible_files {
            std::fs::write(app_dir.join(rel), &payload).unwrap();
        }

        let ipa_path = dir.path().join("Media.ipa");
        package_app_as_ipa(&app_dir, &ipa_path).unwrap();

        let mut archive = ZipArchive::new(File::open(&ipa_path).unwrap()).unwrap();
        for rel in precompressed_files {
            let entry = archive.by_name(&format!("Payload/Media.app/{rel}")).unwrap();
            assert_eq!(
                entry.compression(),
                CompressionMethod::Stored,
                "expected Stored for {rel}"
            );
            assert_eq!(entry.size(), payload.len() as u64);
        }

        for rel in compressible_files {
            let entry = archive.by_name(&format!("Payload/Media.app/{rel}")).unwrap();
            assert_eq!(
                entry.compression(),
                CompressionMethod::Deflated,
                "expected Deflated for {rel}"
            );
            assert!(
                entry.compressed_size() < entry.size(),
                "expected Deflated entry {rel} to compress repetitive payload"
            );
        }

        // Round-trip metadata read matches Info.plist
        let meta = read_bundle_metadata(&ipa_path).unwrap();
        assert_eq!(meta.bundle_id, "com.example.demo");
        assert_eq!(meta.app_name, "Demo App");
    }

    #[test]
    fn should_store_uncompressed_covers_all_configured_extensions() {
        for ext in PRECOMPRESSED_EXTENSIONS {
            let lower = format!("file.{ext}");
            let upper = format!("file.{}", ext.to_ascii_uppercase());
            assert!(should_store_uncompressed(Path::new(&lower)), "{lower}");
            assert!(should_store_uncompressed(Path::new(&upper)), "{upper}");
        }
        for other in ["MyApp", "Info.plist", "bundle.js", "styles.css", "strings.txt", "bin.dylib"] {
            assert!(!should_store_uncompressed(Path::new(other)), "{other}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn preserves_symlinks_and_unix_permissions_in_ipa() {
        use std::os::unix::fs::{PermissionsExt, symlink};

        let dir = tempdir().unwrap();
        let app_dir = dir.path().join("Perms.app");
        let fw_dir = app_dir.join("Frameworks/Demo.framework");
        std::fs::create_dir_all(fw_dir.join("Versions/A")).unwrap();
        std::fs::write(app_dir.join("Info.plist"), SAMPLE_INFO_PLIST).unwrap();

        let bin_path = app_dir.join("Perms");
        std::fs::write(&bin_path, b"#!/bin/sh\necho hi\n").unwrap();
        std::fs::set_permissions(&bin_path, std::fs::Permissions::from_mode(0o755)).unwrap();

        let asset_path = app_dir.join("icon.png");
        std::fs::write(&asset_path, b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::set_permissions(&asset_path, std::fs::Permissions::from_mode(0o644)).unwrap();

        symlink("A", fw_dir.join("Versions/Current")).unwrap();

        let ipa_path = dir.path().join("Perms.ipa");
        package_app_as_ipa(&app_dir, &ipa_path).unwrap();

        let mut archive = ZipArchive::new(File::open(&ipa_path).unwrap()).unwrap();

        let exec_entry = archive.by_name("Payload/Perms.app/Perms").unwrap();
        assert_eq!(exec_entry.unix_mode().unwrap() & 0o777, 0o755);
        drop(exec_entry);

        let png_entry = archive.by_name("Payload/Perms.app/icon.png").unwrap();
        assert_eq!(png_entry.compression(), CompressionMethod::Stored);
        assert_eq!(png_entry.unix_mode().unwrap() & 0o777, 0o644);
        drop(png_entry);

        let mut link_entry = archive
            .by_name("Payload/Perms.app/Frameworks/Demo.framework/Versions/Current")
            .unwrap();
        assert!(link_entry.is_symlink());
        assert_eq!(link_entry.compression(), CompressionMethod::Stored);
        assert_eq!(link_entry.unix_mode().unwrap(), 0o120777);
        let mut link_target = String::new();
        link_entry.read_to_string(&mut link_target).unwrap();
        assert_eq!(link_target, "A");
    }

    #[test]
    fn read_bundle_metadata_finds_top_level_and_rejects_nested_or_missing() {
        let dir = tempdir().unwrap();

        // Archive with only nested PlugIns Info.plist (must be rejected)
        let nested_only = dir.path().join("nested-only.ipa");
        {
            let mut w = ZipWriter::new(File::create(&nested_only).unwrap());
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            w.start_file("Payload/MyApp.app/PlugIns/Ext.appex/Info.plist", opts)
                .unwrap();
            w.write_all(SAMPLE_INFO_PLIST.as_bytes()).unwrap();
            w.start_file("Other/MyApp.app/Info.plist", opts).unwrap();
            w.write_all(SAMPLE_INFO_PLIST.as_bytes()).unwrap();
            w.start_file("Payload/NotAnApp/Info.plist", opts).unwrap();
            w.write_all(SAMPLE_INFO_PLIST.as_bytes()).unwrap();
            w.finish().unwrap();
        }
        let err = read_bundle_metadata(&nested_only).unwrap_err();
        assert!(
            err.contains("No Payload/*.app/Info.plist found"),
            "unexpected error: {err}"
        );

        // Archive with nested Info.plist BEFORE top-level Info.plist (must pick top-level)
        let both = dir.path().join("both.ipa");
        {
            let mut w = ZipWriter::new(File::create(&both).unwrap());
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            let nested_plist = SAMPLE_INFO_PLIST
                .replace("com.example.demo", "com.example.extension")
                .replace("Demo App", "Extension");
            w.start_file("Payload/MyApp.app/PlugIns/Ext.app/Info.plist", opts)
                .unwrap();
            w.write_all(nested_plist.as_bytes()).unwrap();
            w.start_file("Payload/MyApp.app/Info.plist", opts).unwrap();
            w.write_all(SAMPLE_INFO_PLIST.as_bytes()).unwrap();
            w.finish().unwrap();
        }
        let meta = read_bundle_metadata(&both).unwrap();
        assert_eq!(meta.bundle_id, "com.example.demo");
        assert_eq!(meta.app_name, "Demo App");
    }

    #[test]
    fn packages_files_larger_than_io_buffer_size() {
        let dir = tempdir().unwrap();
        let app_dir = dir.path().join("Large.app");
        std::fs::create_dir_all(&app_dir).unwrap();
        std::fs::write(app_dir.join("Info.plist"), SAMPLE_INFO_PLIST).unwrap();

        let big_bin: Vec<u8> = (0..(IO_BUFFER_SIZE * 2 + 12345))
            .map(|i| (i % 251) as u8)
            .collect();
        std::fs::write(app_dir.join("Large"), &big_bin).unwrap();
        std::fs::write(app_dir.join("video.mp4"), &big_bin).unwrap();

        let ipa_path = dir.path().join("Large.ipa");
        package_app_as_ipa(&app_dir, &ipa_path).unwrap();

        let mut archive = ZipArchive::new(File::open(&ipa_path).unwrap()).unwrap();
        let mut read_bin = Vec::new();
        archive
            .by_name("Payload/Large.app/Large")
            .unwrap()
            .read_to_end(&mut read_bin)
            .unwrap();
        assert_eq!(read_bin, big_bin);

        let mut read_mp4 = Vec::new();
        let mut mp4_entry = archive.by_name("Payload/Large.app/video.mp4").unwrap();
        assert_eq!(mp4_entry.compression(), CompressionMethod::Stored);
        mp4_entry.read_to_end(&mut read_mp4).unwrap();
        assert_eq!(read_mp4, big_bin);
    }
}
