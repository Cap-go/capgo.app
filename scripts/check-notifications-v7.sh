#!/usr/bin/env bash
# Installs the packed notifications plugin in a new Capacitor 7 app and compiles that
# app for Android and iOS. Needs macOS with Xcode, JDK 21 and the Android SDK.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
app="$(mktemp -d)"
trap 'rm -rf "${app}"' EXIT

cd "${root}/packages/capacitor-notifications"
bun run build
npm pack --ignore-scripts --pack-destination "${app}"

cd "${app}"
mkdir www
echo '<!doctype html><title>Capacitor 7</title>' > www/index.html
echo '{"name":"notifications-capacitor-7","private":true}' > package.json
echo '{"appId":"app.capgo.notifications.cap7","appName":"Cap7","webDir":"www"}' > capacitor.config.json
# No --legacy-peer-deps: the install must resolve like it does for users.
npm install --no-audit --no-fund \
  @capacitor/core@7 @capacitor/cli@7 @capacitor/android@7 @capacitor/ios@7 \
  @capgo/capacitor-updater@7 ./capgo-capacitor-notifications-*.tgz

npx cap add android
(cd android && ./gradlew --no-daemon :app:assembleDebug)

build_ios() {
  # Capacitor 7 projects target iOS 14, which Xcode 27 no longer builds.
  xcodebuild build -quiet "$@" -scheme App \
    -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "${app}/DerivedData" \
    IPHONEOS_DEPLOYMENT_TARGET=15.0 CODE_SIGNING_ALLOWED=NO
}

npx cap add ios --packagemanager CocoaPods
build_ios -workspace ios/App/App.xcworkspace
echo "iOS build with CocoaPods passed"

rm -rf ios DerivedData
# Capacitor CLI 7.6.11 creates the SPM project, then fails because it runs the
# CocoaPods update. The sync detects SPM from the created project.
npx cap add ios --packagemanager SPM || true
npx cap sync ios
grep -q CapgoCapacitorNotifications ios/App/CapApp-SPM/Package.swift
build_ios -project ios/App/App.xcodeproj
echo "iOS build with SPM passed"
