# Capgo Plugin Index, part 1 of 4

Packages `@capgo/background-geolocation` to `@capgo/capacitor-file-compressor`. See [capgo-plugin-index.md](capgo-plugin-index.md) for every package and its part.

## Background Geolocation

- **Package**: `@capgo/background-geolocation`
- **Purpose**: Accurate background geolocation and native geofencing for Capacitor apps on iOS and Android.
- **Install**:

```bash
npm install @capgo/background-geolocation
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `addGeofence()`, `checkPermissions()`, `clearGeofenceQueue()`, `clearLocationLog()`, `getLocationLog()`, `getMonitoredGeofences()`, `getPluginVersion()`, `openSettings()`, `removeAllGeofences()`, `removeGeofence()`, `requestPermissions()`, `setPlannedRoute()`, `setupGeofencing()`, `start()`, `stop()`, `updateHeaders()`
- **Events**: `geofenceError`, `geofenceTransition`
- **Plugin config keys** (`BackgroundGeolocation`): none in `definitions.ts`

- **Versions reviewed**: `8.4.5` to `8.6.0`
- **Methods added**: `clearGeofenceQueue()`, `clearLocationLog()`, `getLocationLog()`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoBackgroundGeolocation.podspec -> android/src/main/,android/src/sqliteEnabled/,android/gradle.properties,android/build.gradle,android/consumer-rules.pro,scripts/configure-dependencies.js,dist/,ios/Sources,ios/SqliteLocationLog,ios/Tests,Package.swift,CapgoBackgroundGeolocation.podspec
- **Docs**: https://capgo.app/docs/plugins/background-geolocation/
- **Repository**: https://github.com/Cap-go/capacitor-background-geolocation

## Camera Preview

- **Package**: `@capgo/camera-preview`
- **Purpose**: Camera preview
- **Install**:

```bash
npm install @capgo/camera-preview
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `capture()`, `captureSample()`, `checkPermissions()`, `deleteFile()`, `flip()`, `getAspectRatio()`, `getAvailableDevices()`, `getDeviceId()`, `getExposureCompensation()`, `getExposureCompensationRange()`, `getExposureMode()`, `getExposureModes()`, `getFlashMode()`, `getGridMode()`, `getHorizontalFov()`, `getOrientation()`, `getPluginVersion()`, `getPreviewSize()`, `getSafeAreaInsets()`, `getSupportedFlashModes()`, `getSupportedPictureSizes()`, `getSupportedVideoCodecs()`, `getSupportedVideoFrameRates()`, `getSupportedVideoQualities()`, `getSupportedVideoStabilizationModes()`, `getVideoCodec()`, `getVideoFrameRate()`, `getVideoQuality()`, `getVideoStabilizationMode()`, `getWhiteBalanceMode()`, `getWhiteBalanceModes()`, `getZoom()`, `getZoomButtonValues()`, `isRunning()`, `isVideoStabilizationSupported()`, `requestPermissions()`, `setAspectRatio()`, `setDeviceId()`, `setExposureCompensation()`, `setExposureMode()`, `setFlashMode()`, `setFocus()`, `setGridMode()`, `setOpacity()`, `setPreviewSize()`, `setVideoCodec()`, `setVideoFrameRate()`, `setVideoQuality()`, `setVideoStabilizationMode()`, `setWhiteBalanceMode()`, `setZoom()`, `start()`, `startBarcodeScanner()`, `startRecordVideo()`, `stop()`, `stopBarcodeScanner()`, `stopRecordVideo()`
- **Events**: `barcodeScanError`, `barcodeScanned`, `cameraInterrupted`, `cameraInterruptionEnded`, `orientationChange`, `recordingFinished`, `screenResize`
- **Plugin config keys** (`CameraPreview`): none in `definitions.ts`

- **Versions reviewed**: `8.11.2` to `8.15.1`
- **Events added**: `cameraInterrupted`, `cameraInterruptionEnded`
- **Platform or packaging**: package files: CapgoCameraPreview.podspec,Package.swift,android/,dist/,ios/ -> CapgoCameraPreview.podspec,Package.swift,android/,dist/,ios/,scripts/configure-dependencies.cjs
- **Docs**: https://capgo.app/docs/plugins/camera-preview/
- **Repository**: https://github.com/Cap-go/capacitor-camera-preview

## Accelerometer

- **Package**: `@capgo/capacitor-accelerometer`
- **Purpose**: Read device accelerometer measurements with Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-accelerometer
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `checkPermissions()`, `getMeasurement()`, `getPluginVersion()`, `isAvailable()`, `requestPermissions()`, `startMeasurementUpdates()`, `stopMeasurementUpdates()`
- **Events**: `measurement`
- **Plugin config keys** (`Accelerometer`): none in `definitions.ts`

- **Versions reviewed**: `8.0.40` to `8.0.55`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/accelerometer/
- **Repository**: https://github.com/Cap-go/capacitor-accelerometer

## Admob

- **Package**: `@capgo/capacitor-admob`
- **Purpose**: Capacitor plugin to bridge AdMob SDKs for iOS and Android
- **Install**:

```bash
npm install @capgo/capacitor-admob
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `adCreate()`, `adHide()`, `adIsLoaded()`, `adLoad()`, `adShow()`, `configRequest()`, `configure()`, `feedAdCreate()`, `feedAdDestroy()`, `feedAdIsLoaded()`, `feedAdLoad()`, `feedAdSetAutoRefresh()`, `feedAdUpdateBounds()`, `getPluginVersion()`, `requestConsentInfo()`, `requestTrackingAuthorization()`, `showConsentForm()`, `showPrivacyOptionsForm()`, `start()`, `trackingAuthorizationStatus()`
- **Events**: none
- **Plugin config keys** (`Admob`): none in `definitions.ts`

- **Versions reviewed**: `8.1.14` to `8.2.7`
- **Methods added**: `feedAdCreate()`, `feedAdDestroy()`, `feedAdIsLoaded()`, `feedAdLoad()`, `feedAdSetAutoRefresh()`, `feedAdUpdateBounds()`, `requestConsentInfo()`, `showConsentForm()`, `showPrivacyOptionsForm()`
- **Docs**: https://capgo.app/docs/plugins/admob/
- **Repository**: https://github.com/Cap-go/capacitor-admob

## Age Range

- **Package**: `@capgo/capacitor-age-range`
- **Purpose**: Cross-platform age range detection. Google Play Age Signals on Android, Apple DeclaredAgeRange on iOS.
- **Install**:

```bash
npm install @capgo/capacitor-age-range
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `requestAgeRange()`
- **Events**: none
- **Plugin config keys** (`AgeRange`): none in `definitions.ts`

- **Versions reviewed**: `8.1.14` to `8.2.3`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/age-range/
- **Repository**: https://github.com/Cap-go/capacitor-age-range

## Alarm

- **Package**: `@capgo/capacitor-alarm`
- **Purpose**: Manage native alarm Capacitor plugin
- **Install**:

```bash
npm install @capgo/capacitor-alarm
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `cancelAlarm()`, `checkPermissions()`, `createAlarm()`, `getAlarms()`, `getOSInfo()`, `getPluginVersion()`, `openAlarms()`, `requestPermissions()`
- **Events**: none
- **Plugin config keys** (`Alarm`): none in `definitions.ts`

- **Versions reviewed**: `8.1.8` to `8.1.14`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/alarm/
- **Repository**: https://github.com/Cap-go/capacitor-alarm

## Android Age Signals

- **Package**: `@capgo/capacitor-android-age-signals`
- **Purpose**: Capacitor plugin that exposes Google Play Age Signals to your app.
- **Install**:

```bash
npm install @capgo/capacitor-android-age-signals
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `checkAgeSignals()`, `getPluginVersion()`
- **Events**: none
- **Plugin config keys** (`AndroidAgeSignals`): none in `definitions.ts`

- **Versions reviewed**: `8.1.18` to `8.1.30`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/age-signals/
- **Repository**: https://github.com/Cap-go/capacitor-android-age-signals

## Android Inline Install

- **Package**: `@capgo/capacitor-android-inline-install`
- **Purpose**: Capacitor plugin to trigger Android inline install feature.
- **Install**:

```bash
npm install @capgo/capacitor-android-inline-install
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `startInlineInstall()`
- **Events**: none
- **Plugin config keys** (`AndroidInlineInstall`): none in `definitions.ts`

- **Versions reviewed**: `8.0.13` to `8.0.19`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/android-inline-install/
- **Repository**: https://github.com/Cap-go/capacitor-android-inline-install

## Android Kiosk

- **Package**: `@capgo/capacitor-android-kiosk`
- **Purpose**: Android Kiosk Mode plugin for Capacitor - Lock device into kiosk mode with launcher functionality
- **Install**:

```bash
npm install @capgo/capacitor-android-kiosk
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `enterKioskMode()`, `exitKioskMode()`, `getPluginVersion()`, `isInKioskMode()`, `isSetAsLauncher()`, `setAllowedKeys()`, `setAsLauncher()`
- **Events**: none
- **Plugin config keys** (`AndroidKiosk`): none in `definitions.ts`

- **Versions reviewed**: `8.2.8` to `8.3.3`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/android-kiosk/
- **Repository**: https://github.com/Cap-go/capacitor-android-kiosk

## Android Sms Retriever

- **Package**: `@capgo/capacitor-android-sms-retriever`
- **Purpose**: Capacitor plugin for Android SMS Retriever and Phone Number Hint APIs.
- **Install**:

```bash
npm install @capgo/capacitor-android-sms-retriever
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getHashString()`, `getPhoneNumber()`, `getPluginVersion()`, `startWatch()`, `stopWatch()`
- **Events**: `smsReceived`, `smsRetrieverError`, `smsRetrieverTimeout`
- **Plugin config keys** (`AndroidSmsRetriever`): none in `definitions.ts`

- **Versions reviewed**: `8.0.10` to `8.1.2`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/android-sms-retriever/
- **Repository**: https://github.com/Cap-go/capacitor-android-sms-retriever

## Android Usagestatsmanager

- **Package**: `@capgo/capacitor-android-usagestatsmanager`
- **Purpose**: Exposes the Android's UsageStatsManager SDK to Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-android-usagestatsmanager
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `isUsageStatsPermissionGranted()`, `openUsageStatsSettings()`, `queryAllPackages()`, `queryAndAggregateUsageStats()`, `queryEvents()`, `queryUsageStats()`
- **Events**: none
- **Plugin config keys** (`AndroidUsagestatsmanager`): none in `definitions.ts`

- **Versions reviewed**: `8.2.1` to `8.2.15`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/android-usagestatsmanager/
- **Repository**: https://github.com/Cap-go/capacitor-android-usagestatsmanager

## App Attest

- **Package**: `@capgo/capacitor-app-attest`
- **Purpose**: App Attest on iOS, Play Integrity on Android, and optional device fraud signals for Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-app-attest
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `attestKey()`, `clearStoredKeyId()`, `createAssertion()`, `createAttestation()`, `generateAssertion()`, `generateKey()`, `getCapabilities()`, `getDeviceCheckToken()`, `getStoredKeyId()`, `getWidevineFingerprint()`, `isSupported()`, `prepare()`, `storeKeyId()`
- **Events**: none
- **Plugin config keys** (`AppAttest`): none in `definitions.ts`

- **Versions reviewed**: `8.2.5` to `8.2.18`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/app-attest/
- **Repository**: https://github.com/Cap-go/capacitor-app-attest

## App Intents

- **Package**: `@capgo/capacitor-app-intents`
- **Purpose**: Siri, Shortcuts, Spotlight, Home Screen quick actions, and Apple App Intents for Capacitor apps with a JavaScript dispatch bridge.
- **Install**:

```bash
npm install @capgo/capacitor-app-intents
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPendingInvocations()`, `getPluginVersion()`, `indexSpotlightEntities()`, `performAppleSchemaTemplate()`, `removePendingInvocation()`, `removeSpotlightEntities()`, `setEntityCatalog()`, `setHomeScreenShortcutItems()`
- **Events**: `appIntentInvoked`
- **Plugin config keys** (`AppIntents`): none in `definitions.ts`

- **Versions reviewed**: `8.1.0` to `8.1.0`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/app-intents/
- **Repository**: https://github.com/Cap-go/capacitor-app-intents

## App Tracking Transparency

- **Package**: `@capgo/capacitor-app-tracking-transparency`
- **Purpose**: Capacitor plugin for iOS App Tracking Transparency framework. Request user authorization to access app-related data for tracking.
- **Install**:

```bash
npm install @capgo/capacitor-app-tracking-transparency
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `getStatus()`, `requestPermission()`
- **Events**: none
- **Plugin config keys** (`AppTrackingTransparency`): none in `definitions.ts`

- **Versions reviewed**: `8.1.15` to `8.1.21`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/app-tracking-transparency/
- **Repository**: https://github.com/Cap-go/capacitor-app-tracking-transparency

## Appinsights

- **Package**: `@capgo/capacitor-appinsights`
- **Purpose**: A wrapper around the https://github.com/apptopia/appinsights SDK
- **Install**:

```bash
npm install @capgo/capacitor-appinsights
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `getState()`, `init()`, `setUserId()`
- **Events**: none
- **Plugin config keys** (`Appinsights`): none in `definitions.ts`

- **Versions reviewed**: `8.0.41` to `8.0.62`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/appinsights/
- **Repository**: https://github.com/Cap-go/capacitor-appinsights

## Appsflyer

- **Package**: `@capgo/capacitor-appsflyer`
- **Purpose**: Capacitor plugin for AppsFlyer attribution, analytics, and deep links.
- **Install**:

```bash
npm install @capgo/capacitor-appsflyer
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `addPushNotificationDeepLinkPath()`, `anonymizeUser()`, `appendParametersToDeepLinkingURL()`, `disableAdvertisingIdentifier()`, `disableAppSetId()`, `disableCollectASA()`, `disableSKAdNetwork()`, `enableFacebookDeferredApplinks()`, `enableTCFDataCollection()`, `generateInviteLink()`, `getAppsFlyerUID()`, `getSdkVersion()`, `initSDK()`, `isSDKStarted()`, `isSDKStopped()`, `logAdRevenue()`, `logCrossPromoteImpression()`, `logEvent()`, `logInvite()`, `logLocation()`, `sendPushNotificationData()`, `setAdditionalData()`, `setAppInviteOneLink()`, `setConsentData()`, `setConsentDataV2()`, `setCurrencyCode()`, `setCurrentDeviceLanguage()`, `setCustomerUserId()`, `setDisableNetworkData()`, `setHost()`, `setOneLinkCustomDomain()`, `setPartnerData()`, `setPhoneNumber()`, `setResolveDeepLinkURLs()`, `setSharingFilter()`, `setSharingFilterForAllPartners()`, `setSharingFilterForPartners()`, `setUserEmails()`, `startSDK()`, `stop()`, `updateServerUninstallToken()`, `validateAndLogInAppPurchaseAndroid()`, `validateAndLogInAppPurchaseIos()`, `validateAndLogInAppPurchaseV2()`
- **Events**: none
- **Plugin config keys** (`Appsflyer`): none in `definitions.ts`

- **Versions reviewed**: `8.1.13` to `8.1.19`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/appsflyer/
- **Repository**: https://github.com/Cap-go/capacitor-appsflyer

## Asset Cache

- **Package**: `@capgo/capacitor-asset-cache`
- **Purpose**: Capacitor plugin for transparent local caching of large images and videos.
- **Install**:

```bash
npm install @capgo/capacitor-asset-cache
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `clear()`, `get()`, `getCacheSize()`, `getPluginVersion()`, `list()`, `remove()`, `resolve()`, `src()`
- **Events**: none
- **Plugin config keys** (`AssetCache`): none in `definitions.ts`

- **Versions reviewed**: `8.1.2` to `8.1.8`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/asset-cache/
- **Repository**: https://github.com/Cap-go/capacitor-asset-cache

## Audio Recorder

- **Package**: `@capgo/capacitor-audio-recorder`
- **Purpose**: Record audio on iOS, Android, and Web with Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-audio-recorder
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `cancelRecording()`, `checkPermissions()`, `getCurrentAmplitude()`, `getPluginVersion()`, `getRecordingStatus()`, `pauseRecording()`, `requestPermissions()`, `resetAudioSessionForPlayback()`, `resumeRecording()`, `startRecording()`, `stopRecording()`
- **Events**: `recordingError`, `recordingInterruptionBegan`, `recordingInterruptionEnded`, `recordingPaused`, `recordingStopped`
- **Plugin config keys** (`AudioRecorder`): none in `definitions.ts`

- **Versions reviewed**: `8.2.7` to `8.3.6`
- **Methods added**: `resetAudioSessionForPlayback()`
- **Events added**: `recordingInterruptionBegan`, `recordingInterruptionEnded`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorAudioRecorder.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorAudioRecorder.podspec
- **Docs**: https://capgo.app/docs/plugins/audio-recorder/
- **Repository**: https://github.com/Cap-go/capacitor-audio-recorder

## Audio Session

- **Package**: `@capgo/capacitor-audio-session`
- **Purpose**: This capacitor plugin allows iOS applications to get notified audio about interrupts & route changes (for example when a headset is connected), and also query and override the audio device in use.
- **Install**:

```bash
npm install @capgo/capacitor-audio-session
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `currentOutputs()`, `getPluginVersion()`, `overrideOutput()`
- **Events**: `interruption`, `routeChanged`
- **Plugin config keys** (`AudioSession`): none in `definitions.ts`

- **Versions reviewed**: `8.0.49` to `8.1.8`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/audiosession/
- **Repository**: https://github.com/Cap-go/capacitor-audiosession

## Auto

- **Package**: `@capgo/capacitor-auto`
- **Purpose**: Capacitor plugin for CarPlay and Android Auto communication.
- **Install**:

```bash
npm install @capgo/capacitor-auto
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `getState()`, `getTransientState()`, `isAvailable()`, `removeState()`, `sendMessage()`, `setRootTemplate()`, `setState()`, `setTransientState()`
- **Events**: `carAction`, `connectionChanged`, `messageReceived`, `stateChanged`
- **Plugin config keys** (`Auto`): none in `definitions.ts`

- **Versions reviewed**: `8.1.8` to `8.1.14`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/auto/
- **Repository**: https://github.com/Cap-go/capacitor-auto

## Autofill Save Password

- **Package**: `@capgo/capacitor-autofill-save-password`
- **Purpose**: Prompt to display dialog for saving password to keychain from webview app
- **Install**:

```bash
npm install @capgo/capacitor-autofill-save-password
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `promptDialog()`, `readPassword()`
- **Events**: none
- **Plugin config keys** (`AutofillSavePassword`): none in `definitions.ts`

- **Versions reviewed**: `8.1.1` to `8.2.3`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/autofill-save-password/
- **Repository**: https://github.com/Cap-go/capacitor-autofill-save-password

## Background Task

- **Package**: `@capgo/capacitor-background-task`
- **Purpose**: Capacitor plugin for periodic background fetch tasks on iOS and Android.
- **Install**:

```bash
npm install @capgo/capacitor-background-task
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `addExpirationListener()`, `cancel()`, `finish()`, `getPendingTaskRuns()`, `getPendingTaskRunsAsync()`, `getRegisteredTasks()`, `getRegisteredTasksAsync()`, `getStatus()`, `getStatusAsync()`, `isTaskRegistered()`, `isTaskRegisteredAsync()`, `registerTask()`, `registerTaskAsync()`, `schedule()`, `statusAsync()`, `triggerTaskWorkerForTesting()`, `triggerTaskWorkerForTestingAsync()`, `unregisterTask()`, `unregisterTaskAsync()`
- **Events**: `backgroundTask`, `expiration`
- **Plugin config keys** (`BackgroundTask`): none in `definitions.ts`

- **Versions reviewed**: `8.1.7` to `8.1.12`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/background-task/
- **Repository**: https://github.com/Cap-go/capacitor-background-task

## Barometer

- **Package**: `@capgo/capacitor-barometer`
- **Purpose**: Access device barometer readings with Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-barometer
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `checkPermissions()`, `getMeasurement()`, `getPluginVersion()`, `isAvailable()`, `requestPermissions()`, `startMeasurementUpdates()`, `stopMeasurementUpdates()`
- **Events**: `measurement`
- **Plugin config keys** (`Barometer`): none in `definitions.ts`

- **Versions reviewed**: `8.0.18` to `8.0.23`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/barometer/
- **Repository**: https://github.com/Cap-go/capacitor-barometer

## Bluetooth Low Energy

- **Package**: `@capgo/capacitor-bluetooth-low-energy`
- **Purpose**: Bluetooth Low Energy (BLE) plugin for Capacitor with support for scanning, connecting, reading, writing, and notifications.
- **Install**:

```bash
npm install @capgo/capacitor-bluetooth-low-energy
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `addGattService()`, `checkPermissions()`, `connect()`, `createBond()`, `disconnect()`, `discoverServices()`, `getConnectedDevices()`, `getPluginVersion()`, `getServices()`, `initialize()`, `isAvailable()`, `isBonded()`, `isEnabled()`, `isLocationEnabled()`, `notifyGattCharacteristicChanged()`, `openAppSettings()`, `openBluetoothSettings()`, `openLocationSettings()`, `readCharacteristic()`, `readDescriptor()`, `readRssi()`, `removeGattService()`, `requestConnectionPriority()`, `requestMtu()`, `requestPermissions()`, `setGattCharacteristicValue()`, `startAdvertising()`, `startCharacteristicNotifications()`, `startForegroundService()`, `startScan()`, `stopAdvertising()`, `stopCharacteristicNotifications()`, `stopForegroundService()`, `stopScan()`, `writeCharacteristic()`, `writeDescriptor()`
- **Events**: `centralConnected`, `centralDisconnected`, `characteristicChanged`, `deviceConnected`, `deviceDisconnected`, `deviceScanned`, `gattCharacteristicReadRequest`, `gattCharacteristicWriteRequest`
- **Plugin config keys** (`BluetoothLowEnergy`): none in `definitions.ts`

- **Versions reviewed**: `8.2.0` to `8.2.7`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/bluetooth-low-energy/
- **Repository**: https://github.com/Cap-go/capacitor-bluetooth-low-energy

## Brightness

- **Package**: `@capgo/capacitor-brightness`
- **Purpose**: Control screen brightness on iOS and Android
- **Install**:

```bash
npm install @capgo/capacitor-brightness
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `checkPermissions()`, `getBrightness()`, `getPluginVersion()`, `getSystemBrightness()`, `getSystemBrightnessMode()`, `isAvailable()`, `isUsingSystemBrightness()`, `requestPermissions()`, `restoreSystemBrightness()`, `setBrightness()`, `setSystemBrightness()`, `setSystemBrightnessMode()`
- **Events**: none
- **Plugin config keys** (`Brightness`): none in `definitions.ts`

- **Versions reviewed**: `8.0.19` to `8.0.24`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/brightness/
- **Repository**: https://github.com/Cap-go/capacitor-brightness

## Calendar

- **Package**: `@capgo/capacitor-calendar`
- **Purpose**: Capacitor plugin for managing calendar events on iOS and Android, with reminders support on iOS.
- **Install**:

```bash
npm install @capgo/capacitor-calendar
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `checkAllPermissions()`, `checkPermission()`, `commit()`, `createCalendar()`, `createEvent()`, `createEventWithPrompt()`, `createReminder()`, `deleteCalendar()`, `deleteEvent()`, `deleteEventWithPrompt()`, `deleteEventsById()`, `deleteReminder()`, `deleteReminderWithPrompt()`, `deleteRemindersById()`, `fetchAllCalendarSources()`, `fetchAllRemindersSources()`, `getDefaultCalendar()`, `getDefaultRemindersList()`, `getReminderById()`, `getRemindersFromLists()`, `getRemindersLists()`, `listCalendars()`, `listEventsInRange()`, `modifyCalendar()`, `modifyEvent()`, `modifyEventWithPrompt()`, `modifyReminder()`, `openCalendar()`, `openReminders()`, `requestAllPermissions()`, `requestFullCalendarAccess()`, `requestFullRemindersAccess()`, `requestPermission()`, `requestReadOnlyCalendarAccess()`, `requestWriteOnlyCalendarAccess()`, `selectCalendarsWithPrompt()`
- **Events**: none
- **Plugin config keys** (`Calendar`): none in `definitions.ts`

- **Versions reviewed**: `8.0.8` to `8.0.15`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/calendar/
- **Repository**: https://github.com/Cap-go/capacitor-calendar

## Compass

- **Package**: `@capgo/capacitor-compass`
- **Purpose**: Native compass heading plugin for Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-compass
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `checkPermissions()`, `getAccuracy()`, `getCurrentHeading()`, `getPluginVersion()`, `requestPermissions()`, `startListening()`, `stopListening()`, `unwatchAccuracy()`, `watchAccuracy()`
- **Events**: `accuracyChange`, `headingChange`
- **Plugin config keys** (`Compass`): none in `definitions.ts`

- **Versions reviewed**: `8.1.19` to `8.1.24`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/compass/
- **Repository**: https://github.com/Cap-go/capacitor-compass

## Contacts

- **Package**: `@capgo/capacitor-contacts`
- **Purpose**: Work with device contacts using Capacitor APIs
- **Install**:

```bash
npm install @capgo/capacitor-contacts
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `checkPermissions()`, `countContacts()`, `createContact()`, `createGroup()`, `deleteContactById()`, `deleteGroupById()`, `displayContactById()`, `displayCreateContact()`, `displayUpdateContactById()`, `getAccounts()`, `getContactById()`, `getContacts()`, `getGroupById()`, `getGroups()`, `getPluginVersion()`, `isAvailable()`, `isSupported()`, `openSettings()`, `pickContact()`, `pickContacts()`, `requestPermissions()`, `updateContactById()`
- **Events**: none
- **Plugin config keys** (`Contacts`): none in `definitions.ts`

- **Versions reviewed**: `8.1.2` to `8.1.10`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/contacts/
- **Repository**: https://github.com/Cap-go/capacitor-contacts

## Contentsquare

- **Package**: `@capgo/capacitor-contentsquare`
- **Purpose**: Capacitor plugin for the Contentsquare mobile analytics SDK on Capacitor 8.
- **Install**:

```bash
npm install @capgo/capacitor-contentsquare
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `collect()`, `excludeURLForReplay()`, `onReady()`, `optIn()`, `optOut()`, `sendDynamicVar()`, `sendDynamicVarWithIntValue()`, `sendDynamicVarWithStringValue()`, `sendScreenName()`, `sendTransaction()`, `setCapturedElementsSelector()`, `setPIISelectors()`
- **Events**: none
- **Plugin config keys** (`Contentsquare`): none in `definitions.ts`

- **Versions reviewed**: `8.1.7` to `8.1.17`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorContentsquare.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorContentsquare.podspec
- **Docs**: https://capgo.app/docs/plugins/contentsquare/
- **Repository**: https://github.com/Cap-go/capacitor-contentsquare

## Crisp

- **Package**: `@capgo/capacitor-crisp`
- **Purpose**: Crisp native SDK for capacitor
- **Install**:

```bash
npm install @capgo/capacitor-crisp
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `configure()`, `enableNotifications()`, `getPluginVersion()`, `handlePushNotification()`, `isCrispPushNotification()`, `openChatboxFromNotification()`, `openMessenger()`, `pushEvent()`, `registerPushToken()`, `reset()`, `sendMessage()`, `setCompany()`, `setInt()`, `setSegment()`, `setShouldPromptForNotificationPermission()`, `setString()`, `setTokenID()`, `setUser()`
- **Events**: `chatClosed`, `chatOpened`, `messageReceived`, `messageSent`, `sessionLoaded`
- **Plugin config keys** (`Crisp`): none in `definitions.ts`

- **Versions reviewed**: `8.2.1` to `8.2.12`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/crisp/
- **Repository**: https://github.com/Cap-go/capacitor-crisp

## Data Storage Sqlite

- **Package**: `@capgo/capacitor-data-storage-sqlite`
- **Purpose**: SQLite Storage of key/value strings pair
- **Install**:

```bash
npm install @capgo/capacitor-data-storage-sqlite
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `clear()`, `closeStore()`, `deleteStore()`, `deleteTable()`, `exportToJson()`, `filtervalues()`, `get()`, `getPluginVersion()`, `importFromJson()`, `isJsonValid()`, `isStoreExists()`, `isStoreOpen()`, `isTable()`, `iskey()`, `keys()`, `keysvalues()`, `openStore()`, `remove()`, `set()`, `setTable()`, `tables()`, `vacuum()`, `values()`
- **Events**: none
- **Plugin config keys** (`DataStorageSqlite`): none in `definitions.ts`

- **Versions reviewed**: `8.0.45` to `8.0.61`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,electron/,CapgoCapacitorDataStorageSqlite.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,electron/,CapgoCapacitorDataStorageSqlite.podspec
- **Docs**: https://capgo.app/docs/plugins/data-storage-sqlite/
- **Repository**: https://github.com/Cap-go/capacitor-data-storage-sqlite

## Date Picker

- **Package**: `@capgo/capacitor-date-picker`
- **Purpose**: Native Capacitor date picker for iOS, Android, and web with fixes for long-standing community issues.
- **Install**:

```bash
npm install @capgo/capacitor-date-picker
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `hide()`, `present()`, `presentRange()`
- **Events**: none
- **Plugin config keys** (`DatePicker`): none in `definitions.ts`

- **Versions reviewed**: `8.1.7` to `8.1.14`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/date-picker/
- **Repository**: https://github.com/Cap-go/capacitor-date-picker

## Device Info

- **Package**: `@capgo/capacitor-device-info`
- **Purpose**: Capacitor plugin for reading CPU, memory, GPU, storage, and onboard sensor metrics.
- **Install**:

```bash
npm install @capgo/capacitor-device-info
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getInfo()`, `getPluginVersion()`, `isMonitoring()`, `startMonitoring()`, `stopMonitoring()`
- **Events**: `deviceInfoUpdate`
- **Plugin config keys** (`DeviceInfo`): none in `definitions.ts`

- **Versions reviewed**: `8.0.10` to `8.0.16`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/device-info/
- **Repository**: https://github.com/Cap-go/capacitor-device-info

## Device Integrity

- **Package**: `@capgo/capacitor-device-integrity`
- **Purpose**: Device integrity and fraud signals for Capacitor using Android Widevine, Play Integrity, iOS App Attest, and DeviceCheck.
- **Install**:

```bash
npm install @capgo/capacitor-device-integrity
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `createAssertion()`, `createAttestation()`, `getCapabilities()`, `getDeviceCheckToken()`, `getWidevineFingerprint()`, `prepareAttestation()`
- **Events**: none
- **Plugin config keys** (`DeviceIntegrity`): none in `definitions.ts`

- **Versions reviewed**: `8.0.8` to `8.0.15`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/device-integrity/
- **Repository**: https://github.com/Cap-go/capacitor-device-integrity

## Document Scanner

- **Package**: `@capgo/capacitor-document-scanner`
- **Purpose**: Capacitor plugin to scan document iOS and Android
- **Install**:

```bash
npm install @capgo/capacitor-document-scanner
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `scanDocument()`
- **Events**: none
- **Plugin config keys** (`DocumentScanner`): none in `definitions.ts`

- **Versions reviewed**: `8.4.3` to `8.4.17`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorDocumentScanner.podspec -> android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorDocumentScanner.podspec,scripts/configure-visionkit-swizzle.mjs
- **Docs**: https://capgo.app/docs/plugins/document-scanner/
- **Repository**: https://github.com/Cap-go/capacitor-document-scanner

## Downloader

- **Package**: `@capgo/capacitor-downloader`
- **Purpose**: Download file in background or foreground
- **Install**:

```bash
npm install @capgo/capacitor-downloader
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `checkStatus()`, `download()`, `getFileInfo()`, `getPluginVersion()`, `pause()`, `resume()`, `stop()`
- **Events**: `downloadCompleted`, `downloadFailed`, `downloadProgress`
- **Plugin config keys** (`Downloader`): none in `definitions.ts`

- **Versions reviewed**: `8.3.1` to `8.3.19`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/downloader/
- **Repository**: https://github.com/Cap-go/capacitor-downloader

## Env

- **Package**: `@capgo/capacitor-env`
- **Purpose**: Set Env var in Capacitor config and read them at runtime
- **Install**:

```bash
npm install @capgo/capacitor-env
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getKey()`, `getPluginVersion()`
- **Events**: none
- **Plugin config keys** (`Env`): none in `definitions.ts`

- **Versions reviewed**: `8.1.35` to `8.1.52`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/env/
- **Repository**: https://github.com/Cap-go/capacitor-env

## Facebook Analytics

- **Package**: `@capgo/capacitor-facebook-analytics`
- **Purpose**: Capacitor plugin for Meta/Facebook App Events analytics.
- **Install**:

```bash
npm install @capgo/capacitor-facebook-analytics
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `disableAdvertiserTracking()`, `enableAdvertiserTracking()`, `getAdvertiserTrackingStatus()`, `getPluginVersion()`, `initAppEvents()`, `logEvent()`, `logPurchase()`
- **Events**: none
- **Plugin config keys** (`FacebookAnalytics`): none in `definitions.ts`

- **Versions reviewed**: `8.1.11` to `8.1.20`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/facebook-analytics/
- **Repository**: https://github.com/Cap-go/capacitor-facebook-analytics

## Fast Sql

- **Package**: `@capgo/capacitor-fast-sql`
- **Purpose**: High-performance native SQLite plugin with custom protocol for efficient sync operations and IndexedDB replacement
- **Install**:

```bash
npm install @capgo/capacitor-fast-sql
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `beginTransaction()`, `commitTransaction()`, `configureWeb()`, `connect()`, `disconnect()`, `execute()`, `getPluginVersion()`, `getServerInfo()`, `rollbackTransaction()`
- **Events**: none
- **Plugin config keys** (`FastSql`): none in `definitions.ts`

- **Versions reviewed**: `8.2.2` to `8.3.1`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorFastSql.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorFastSql.podspec
- **Docs**: https://capgo.app/docs/plugins/fast-sql/
- **Repository**: https://github.com/Cap-go/capacitor-fast-sql

## Ffmpeg

- **Package**: `@capgo/capacitor-ffmpeg`
- **Purpose**: Exposes the FFmpeg API to Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-ffmpeg
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `convertAudio()`, `convertImage()`, `getCapabilities()`, `getPluginVersion()`, `reencodeVideo()`
- **Events**: `progress`
- **Plugin config keys** (`Ffmpeg`): none in `definitions.ts`
- **Docs**: https://capgo.app/docs/plugins/ffmpeg/
- **Repository**: https://github.com/Cap-go/capacitor-ffmpeg

## File

- **Package**: `@capgo/capacitor-file`
- **Purpose**: Capacitor plugin for file system operations, compatible with Cordova File plugin API
- **Install**:

```bash
npm install @capgo/capacitor-file
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `appendFile()`, `checkPermissions()`, `copy()`, `deleteFile()`, `exists()`, `getDirectories()`, `getDirectory()`, `getFile()`, `getFreeDiskSpace()`, `getMetadata()`, `getPluginVersion()`, `getUri()`, `mkdir()`, `move()`, `readAsDataURL()`, `readFile()`, `readdir()`, `rename()`, `requestFileSystem()`, `requestPermissions()`, `resolveLocalFileSystemURL()`, `rmdir()`, `stat()`, `truncate()`, `writeFile()`
- **Events**: `readProgress`, `writeProgress`
- **Plugin config keys** (`File`): none in `definitions.ts`

- **Versions reviewed**: `8.0.16` to `8.0.24`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/file/
- **Repository**: https://github.com/Cap-go/capacitor-file

## File Compressor

- **Package**: `@capgo/capacitor-file-compressor`
- **Purpose**: Capacitor plugin for efficient image compression supporting PNG, JPEG, and WebP formats across iOS, Android, and Web platforms
- **Install**:

```bash
npm install @capgo/capacitor-file-compressor
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `compressImage()`, `getPluginVersion()`
- **Events**: none
- **Plugin config keys** (`FileCompressor`): none in `definitions.ts`

- **Versions reviewed**: `8.1.4` to `8.1.19`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/file-compressor/
- **Repository**: https://github.com/Cap-go/capacitor-file-compressor
