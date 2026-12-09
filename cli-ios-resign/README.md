# Capgo iOS Local Re-Sign & Install Helper (`capgo-ios-resign`)

Cross-platform Rust binary used by `@capgo/cli` (`build ios install`, `build ios resign`,
`build ios devices`, `build ios refresh`) to locally re-sign unsigned iOS `.ipa` archives
with a **free or paid Apple ID** and install them onto an iPhone over USB or Wi-Fi.

## Security & Privacy Model

- **Apple ID credentials never leave the user's machine.** `@capgo/cli` prompts locally
  and pipes the password to `capgo-ios-resign` over `stdin` (never argv) for direct
  Apple GrandSlam/SRP + 2FA authentication. Neither passwords nor Apple session tokens
  are ever sent to Capgo servers.
- **No proprietary dependencies.** Built purely on MIT/Apache-2.0/BSD open-source crates
  (`isideload`, `idevice`, `apple-codesign-quick`).
- **Structured JSON-lines protocol.** Every command writes machine-readable JSON lines on
  `stdout` (`progress`, `two_factor_required`, final `{ ok: true | false, ... }`) and
  redacts passwords from all error messages.

## Apple Free-Account Limits

When signing with a free (non-$99) Apple ID Personal Team:
- Signatures expire after **7 days** — renew over USB or Wi-Fi with `npx @capgo/cli build ios refresh`.
- Up to **3 active sideloaded apps** per iPhone and **10 App IDs** per rolling 7-day window.
- Up to **2 active development certificates** per Apple ID (pass `--revoke-oldest-cert` to replace an old one).
- First-time install requires **Settings → General → VPN & Device Management → Trust** and
  **Settings → Privacy & Security → Developer Mode** on iOS 16+.

## Local Development

```bash
cargo test --manifest-path cli-ios-resign/Cargo.toml
cargo build --release --manifest-path cli-ios-resign/Cargo.toml
CAPGO_IOS_RESIGN_HELPER_PATH="$PWD/cli-ios-resign/target/release/capgo-ios-resign" \
  node cli/dist/index.js build ios devices
```

## Release

Run the **`Build and publish iOS resign helper`** GitHub Actions workflow
(`.github/workflows/publish_ios_resign_helper.yml`) or push a `cli-ios-resign-X.Y.Z` tag.
It builds binaries for `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, and
`win32-x64`, Developer ID signs & notarizes the macOS binaries, smoke-tests each binary,
and publishes `@capgo/cli-ios-resign-<platform>-<arch>` packages with npm provenance.
