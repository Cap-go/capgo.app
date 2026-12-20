# Capgo Plugin Index, part 4 of 4

Packages `@capgo/capacitor-updater` to `@capgo/native-purchases`. See [capgo-plugin-index.md](capgo-plugin-index.md) for every package and its part.

## Updater

- **Package**: `@capgo/capacitor-updater`
- **Purpose**: Live update for capacitor apps
- **Install**:

```bash
npm install @capgo/capacitor-updater
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `cancelDelay()`, `checkPreviewUpdate()`, `completeFlexibleUpdate()`, `current()`, `delete()`, `deletePreview()`, `download()`, `getAppId()`, `getAppUpdateInfo()`, `getBuiltinVersion()`, `getBundleDownloadSize()`, `getChannel()`, `getDeviceId()`, `getFailedUpdate()`, `getLatest()`, `getMissingBundleFiles()`, `getNextBundle()`, `getPluginVersion()`, `isAutoUpdateAvailable()`, `isAutoUpdateEnabled()`, `isShakeChannelSelectorEnabled()`, `isShakeMenuEnabled()`, `list()`, `listChannels()`, `listPreviews()`, `next()`, `notifyAppReady()`, `openAppStore()`, `performImmediateUpdate()`, `reload()`, `reset()`, `resetPreview()`, `set()`, `setAppId()`, `setBundleError()`, `setChannel()`, `setChannelUrl()`, `setCustomId()`, `setMultiDelay()`, `setPreview()`, `setShakeChannelSelector()`, `setShakeMenu()`, `setStatsUrl()`, `setUpdateUrl()`, `startFlexibleUpdate()`, `startPreviewSession()`, `triggerUpdateCheck()`, `unsetChannel()`, `updatePreview()`
- **Events**: `appReady`, `appReloaded`, `breakingAvailable`, `channelPrivate`, `download`, `downloadComplete`, `downloadFailed`, `majorAvailable`, `noNeedUpdate`, `onFlexibleUpdateStateChange`, `set`, `setNext`, `updateAvailable`, `updateCheckResult`, `updateFailed`, `updaterEvent`
- **Plugin config keys** (`CapacitorUpdater`): `allowHttpsToHttpRedirect`, `allowManualBundleError`, `allowModifyAppId`, `allowModifyUrl`, `allowPreview`, `allowSetDefaultChannel`, `allowShakeChannelSelector`, `appId`, `appReadyTimeout`, `autoDeleteFailed`, `autoDeletePrevious`, `autoSplashscreen`, `autoSplashscreenLoader`, `autoSplashscreenTimeout`, `autoUpdate`, `builtinMinimum`, `channelUrl`, `defaultChannel`, `directUpdate`, `disableJSLogging`, `httpsOnly`, `keepUrlPathAfterReload`, `localApi`, `localApiFiles`, `localHost`, `localS3`, `localSupa`, `localSupaAnon`, `localWebHost`, `nativeUpdatePrompt`, `nativeUpdatePromptCooldownHours`, `nativeUpdatePromptCountry`, `nativeUpdatePromptLaterButton`, `nativeUpdatePromptMessage`, `nativeUpdatePromptOnStoreCheck`, `nativeUpdatePromptTitle`, `nativeUpdatePromptUpdateButton`, `osLogging`, `periodCheckDelay`, `persistCustomId`, `persistDefaultChannelOnReinstall`, `persistModifyUrl`, `publicKey`, `resetWhenUpdate`, `responseTimeout`, `shakeMenu`, `shakeMenuGesture`, `statsUrl`, `updateUrl`, `version`

- **Versions reviewed**: `8.51.15` to `8.54.2`
- **Events added**: `updaterEvent`
- **Config keys added** (`CapacitorUpdater`): `allowHttpsToHttpRedirect`, `builtinMinimum`, `httpsOnly`, `nativeUpdatePrompt`, `nativeUpdatePromptCooldownHours`, `nativeUpdatePromptCountry`, `nativeUpdatePromptLaterButton`, `nativeUpdatePromptMessage`, `nativeUpdatePromptOnStoreCheck`, `nativeUpdatePromptTitle`, `nativeUpdatePromptUpdateButton`
- **Platform or packaging**: package files: android/src/main/,android/proguard-rules.pro,android/build.gradle,dist/,ios/Sources/,CapgoCapacitorUpdater.podspec,Package.swift -> android/src/main/,android/proguard-rules.pro,android/build.gradle,dist/,ios/Sources/,CapgoCapacitorUpdater.podspec,Package.swift,scripts/builtin-hashes-lib.mjs,scripts/capacitor-builtin-hashes-hook.mjs,scripts/resolve-real-path.mjs
- **Docs**: https://capgo.app/docs/plugins/updater/
- **Repository**: https://github.com/Cap-go/capacitor-updater

## Uploader

- **Package**: `@capgo/capacitor-uploader`
- **Purpose**: Upload file natively
- **Install**:

```bash
npm install @capgo/capacitor-uploader
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `acknowledgeEvent()`, `getPluginVersion()`, `removeUpload()`, `startUpload()`, `uploadMultipart()`
- **Events**: `events`
- **Plugin config keys** (`Uploader`): none in `definitions.ts`

- **Versions reviewed**: `8.3.13` to `8.3.27`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/uploader/
- **Repository**: https://github.com/Cap-go/capacitor-uploader

## Uwb

- **Package**: `@capgo/capacitor-uwb`
- **Purpose**: Capacitor plugin for Ultra-Wideband (UWB) ranging on iOS and Android.
- **Install**:

```bash
npm install @capgo/capacitor-uwb
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getDiscoveryToken()`, `getPluginVersion()`, `isAvailable()`, `startControleeSession()`, `startControllerSession()`, `startPeerSession()`, `stopSession()`
- **Events**: `rangingUpdate`, `sessionStateChanged`
- **Plugin config keys** (`Uwb`): none in `definitions.ts`

- **Versions reviewed**: `8.0.4` to `8.0.9`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/uwb/
- **Repository**: https://github.com/Cap-go/capacitor-uwb

## Verisoul

- **Package**: `@capgo/capacitor-verisoul`
- **Purpose**: Capacitor plugin for Verisoul fraud prevention sessions.
- **Install**:

```bash
npm install @capgo/capacitor-verisoul
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `configure()`, `getSessionId()`, `recordTouchEvent()`, `reinitialize()`
- **Events**: none
- **Plugin config keys** (`Verisoul`): none in `definitions.ts`

- **Versions reviewed**: `8.0.10` to `8.0.17`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/verisoul/
- **Repository**: https://github.com/Cap-go/capacitor-verisoul

## Video Player

- **Package**: `@capgo/capacitor-video-player`
- **Purpose**: Capacitor plugin to play video in native player
- **Install**:

```bash
npm install @capgo/capacitor-video-player
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `exitPlayer()`, `getCurrentTime()`, `getDuration()`, `getMuted()`, `getPluginVersion()`, `getRate()`, `getVolume()`, `hidePlayer()`, `initPlayer()`, `isControllerIsFullyVisible()`, `isPlaying()`, `pause()`, `play()`, `setCurrentTime()`, `setMuted()`, `setRate()`, `setVolume()`, `showController()`, `showPlayer()`, `stopAllPlayers()`
- **Events**: none
- **Plugin config keys** (`VideoPlayer`): none in `definitions.ts`

- **Versions reviewed**: `8.2.8` to `8.3.0`
- **Methods added**: `getPluginVersion()`
- **Docs**: https://capgo.app/docs/plugins/video-player/
- **Repository**: https://github.com/Cap-go/capacitor-video-player

## Video Thumbnails

- **Package**: `@capgo/capacitor-video-thumbnails`
- **Purpose**: Generate video thumbnails from local or remote video files
- **Install**:

```bash
npm install @capgo/capacitor-video-thumbnails
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `getThumbnail()`
- **Events**: none
- **Plugin config keys** (`VideoThumbnails`): none in `definitions.ts`

- **Versions reviewed**: `8.1.19` to `8.1.25`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/video-thumbnails/
- **Repository**: https://github.com/Cap-go/capacitor-video-thumbnails

## Volume Buttons

- **Package**: `@capgo/capacitor-volume-buttons`
- **Purpose**: Capacitor plugin to listen to volume button presses
- **Install**:

```bash
npm install @capgo/capacitor-volume-buttons
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`
- **Events**: `volumeButtonPressed`
- **Plugin config keys** (`VolumeButtons`): none in `definitions.ts`

- **Versions reviewed**: `8.1.1` to `8.1.6`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/volume-buttons/
- **Repository**: https://github.com/Cap-go/capacitor-volume-buttons

## Watch

- **Package**: `@capgo/capacitor-watch`
- **Purpose**: Capacitor plugin for Apple Watch communication with bidirectional messaging support
- **Install**:

```bash
npm install @capgo/capacitor-watch
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getInfo()`, `getPluginVersion()`, `replyToMessage()`, `sendMessage()`, `transferUserInfo()`, `updateApplicationContext()`
- **Events**: `activationStateChanged`, `applicationContextReceived`, `messageReceived`, `messageReceivedWithReply`, `reachabilityChanged`, `userInfoReceived`
- **Plugin config keys** (`Watch`): none in `definitions.ts`

- **Versions reviewed**: `8.1.3` to `8.1.20`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/watch/
- **Repository**: https://github.com/Cap-go/capacitor-watch

## Webview Crash

- **Package**: `@capgo/capacitor-webview-crash`
- **Purpose**: Capacitor plugin for detecting WebView crash recovery and restarting long-running WebViews natively.
- **Install**:

```bash
npm install @capgo/capacitor-webview-crash
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `clearPendingCrashInfo()`, `getPendingCrashInfo()`, `restartWebView()`, `simulateCrashRecovery()`
- **Events**: `webViewRestoredAfterCrash`
- **Plugin config keys** (`WebviewCrash`): none in `definitions.ts`

- **Versions reviewed**: `8.1.9` to `8.1.13`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/webview-crash/
- **Repository**: https://github.com/Cap-go/capacitor-webview-crash

## Webview Guardian

- **Package**: `@capgo/capacitor-webview-guardian`
- **Purpose**: Capacitor plugin to Detect when the WebView was killed in the background and relaunch it on foreground.
- **Install**:

```bash
npm install @capgo/capacitor-webview-guardian
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `checkNow()`, `getState()`, `startMonitoring()`, `stopMonitoring()`
- **Events**: `foreground`
- **Plugin config keys** (`WebviewGuardian`): none in `definitions.ts`

- **Versions reviewed**: `8.0.23` to `8.1.4`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/webview-guardian/
- **Repository**: https://github.com/Cap-go/capacitor-webview-guardian

## Webview Version Checker

- **Package**: `@capgo/capacitor-webview-version-checker`
- **Purpose**: Capacitor plugin for checking outdated Android WebView engines, emitting status events, and presenting native update prompts.
- **Install**:

```bash
npm install @capgo/capacitor-webview-version-checker
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `check()`, `getLastStatus()`, `openUpdatePage()`, `showUpdatePrompt()`, `startMonitoring()`, `stopMonitoring()`
- **Events**: `statusChanged`, `webViewLatest`, `webViewOutdated`
- **Plugin config keys** (`WebviewVersionChecker`): none in `definitions.ts`

- **Versions reviewed**: `8.2.11` to `8.2.19`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/webview-version-checker/
- **Repository**: https://github.com/Cap-go/capacitor-webview-version-checker

## Wechat

- **Package**: `@capgo/capacitor-wechat`
- **Purpose**: WeChat SDK for Capacitor - enables authentication, sharing, payments, and mini-programs
- **Install**:

```bash
npm install @capgo/capacitor-wechat
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `auth()`, `chooseInvoice()`, `getPluginVersion()`, `initialize()`, `isInstalled()`, `openMiniProgram()`, `sendPaymentRequest()`, `share()`
- **Events**: none
- **Plugin config keys** (`Wechat`): none in `definitions.ts`

- **Versions reviewed**: `8.0.42` to `8.0.56`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/wechat/
- **Repository**: https://github.com/Cap-go/capacitor-wechat

## Widget Kit

- **Package**: `@capgo/capacitor-widget-kit`
- **Purpose**: Capacitor plugin for generic iOS Home Screen widgets, WidgetKit, and Live Activities using SVG templates, declarative actions, and shared App Group persistence.
- **Install**:

```bash
npm install @capgo/capacitor-widget-kit
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `acknowledgeTemplateEvents()`, `acknowledgeWidgetMessages()`, `areActivitiesSupported()`, `completeWidgetMessage()`, `endTemplateActivity()`, `getPluginVersion()`, `getTemplateActivity()`, `getWidgetSession()`, `listTemplateActivities()`, `listTemplateEvents()`, `listWidgetMessages()`, `listWidgetSessions()`, `performTemplateAction()`, `reloadWidgets()`, `sendWidgetMessage()`, `startTemplateActivity()`, `startTemplateWidget()`, `startWidgetSession()`, `stopWidgetSession()`, `updateTemplateActivity()`, `updateWidgetSession()`
- **Events**: none
- **Plugin config keys** (`WidgetKit`): none in `definitions.ts`

- **Versions reviewed**: `8.1.9` to `8.2.0`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/widget-kit/
- **Repository**: https://github.com/Cap-go/capacitor-widget-kit

## Wifi

- **Package**: `@capgo/capacitor-wifi`
- **Purpose**: Manage WiFi connectivity for your Capacitor app
- **Install**:

```bash
npm install @capgo/capacitor-wifi
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `addNetwork()`, `checkPermissions()`, `connect()`, `disconnect()`, `getAvailableNetworks()`, `getIpAddress()`, `getPluginVersion()`, `getRssi()`, `getSsid()`, `getWifiInfo()`, `isEnabled()`, `isNetworkSaved()`, `requestPermissions()`, `shareNetwork()`, `startScan()`
- **Events**: `networksScanned`
- **Plugin config keys** (`Wifi`): none in `definitions.ts`

- **Versions reviewed**: `8.5.2` to `8.5.10`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorWifi.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorWifi.podspec
- **Docs**: https://capgo.app/docs/plugins/wifi/
- **Repository**: https://github.com/Cap-go/capacitor-wifi

## Youtube Player

- **Package**: `@capgo/capacitor-youtube-player`
- **Purpose**: Capacitor player to embed YouTube player controls in Capacitor apps
- **Install**:

```bash
npm install @capgo/capacitor-youtube-player
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `createPlayer()`, `cuePlaylist()`, `cueVideoById()`, `cueVideoByUrl()`, `destroy()`, `getAllPlayersEventsState()`, `getAvailablePlaybackRates()`, `getAvailableQualityLevels()`, `getCurrentTime()`, `getDuration()`, `getIframe()`, `getPlaybackQuality()`, `getPlaybackRate()`, `getPlayerState()`, `getPlaylist()`, `getPlaylistIndex()`, `getPluginVersion()`, `getVideoEmbedCode()`, `getVideoLoadedFraction()`, `getVideoUrl()`, `getVolume()`, `initialize()`, `isMuted()`, `loadPlaylist()`, `loadVideoById()`, `loadVideoByUrl()`, `mute()`, `nextVideo()`, `pauseVideo()`, `playVideo()`, `playVideoAt()`, `previousVideo()`, `seekTo()`, `setLoop()`, `setPlaybackQuality()`, `setPlaybackRate()`, `setPlayerFrame()`, `setShuffle()`, `setSize()`, `setVolume()`, `stopVideo()`, `toggleFullScreen()`, `unMute()`
- **Events**: none
- **Plugin config keys** (`YoutubePlayer`): none in `definitions.ts`

- **Versions reviewed**: `8.2.17` to `8.3.16`
- **Methods added**: `createPlayer()`, `setPlayerFrame()`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,scripts/,Package.swift,CapgoCapacitorYoutubePlayer.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,scripts/,Package.swift,CapgoCapacitorYoutubePlayer.podspec
- **Docs**: https://capgo.app/docs/plugins/youtube-player/
- **Repository**: https://github.com/Cap-go/capacitor-youtube-player

## Zebra Datawedge

- **Package**: `@capgo/capacitor-zebra-datawedge`
- **Purpose**: Capacitor plugin for Zebra DataWedge profile management, notifications, queries, and soft scanning on Zebra Android devices.
- **Install**:

```bash
npm install @capgo/capacitor-zebra-datawedge
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `cloneProfile()`, `configureDiagnostics()`, `createProfile()`, `deleteProfile()`, `disableDatawedge()`, `disableScannerInput()`, `enableDatawedge()`, `enableScannerInput()`, `enumerateScanners()`, `enumerateTriggers()`, `getActiveProfile()`, `getAssociatedApps()`, `getConfig()`, `getDatawedgeStatus()`, `getDiagnostics()`, `getDisabledAppList()`, `getIgnoreDisabledProfiles()`, `getPluginVersion()`, `getProfilesList()`, `getScannerStatus()`, `getVersionInfo()`, `importConfig()`, `notify()`, `registerForNotification()`, `registerScanIntentAction()`, `renameProfile()`, `resetDefaultProfile()`, `restoreConfig()`, `setConfig()`, `setDefaultProfile()`, `setDisabledAppList()`, `setIgnoreDisabledProfiles()`, `setReportingOptions()`, `softRfidTrigger()`, `softScanTrigger()`, `switchScanner()`, `switchScannerParams()`, `switchToProfile()`, `unRegisterForNotification()`
- **Events**: `notification`, `scan`
- **Plugin config keys** (`ZebraDatawedge`): none in `definitions.ts`

- **Versions reviewed**: `8.1.9` to `8.2.5`
- **Methods added**: `configureDiagnostics()`, `getDiagnostics()`, `registerScanIntentAction()`
- **Docs**: https://capgo.app/docs/plugins/zebra-datawedge/
- **Repository**: https://github.com/Cap-go/capacitor-zebra-datawedge

## Zip

- **Package**: `@capgo/capacitor-zip`
- **Purpose**: A free Capacitor plugin for zipping and unzipping files on iOS, Android, and Web.
- **Install**:

```bash
npm install @capgo/capacitor-zip
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `unzip()`, `zip()`
- **Events**: `progress`
- **Plugin config keys** (`Zip`): none in `definitions.ts`

- **Versions reviewed**: `8.1.18` to `8.2.3`
- **Events added**: `progress`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorZip.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorZip.podspec
- **Docs**: https://capgo.app/docs/plugins/zip/
- **Repository**: https://github.com/Cap-go/capacitor-zip

## Cordova Updater

- **Package**: `@capgo/cordova-updater`
- **Purpose**: Live update Cordova plugin for Capgo
- **Install**:

```bash
npm install @capgo/cordova-updater
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `cancelDelay()`, `checkPreviewUpdate()`, `completeFlexibleUpdate()`, `current()`, `delete()`, `deletePreview()`, `download()`, `getAppId()`, `getAppUpdateInfo()`, `getBuiltinVersion()`, `getBundleDownloadSize()`, `getChannel()`, `getDeviceId()`, `getFailedUpdate()`, `getLatest()`, `getMissingBundleFiles()`, `getNextBundle()`, `getPluginVersion()`, `isAutoUpdateAvailable()`, `isAutoUpdateEnabled()`, `isShakeChannelSelectorEnabled()`, `isShakeMenuEnabled()`, `list()`, `listChannels()`, `listPreviews()`, `next()`, `notifyAppReady()`, `openAppStore()`, `performImmediateUpdate()`, `reload()`, `reset()`, `resetPreview()`, `set()`, `setAppId()`, `setBundleError()`, `setChannel()`, `setChannelUrl()`, `setCustomId()`, `setMultiDelay()`, `setPreview()`, `setShakeChannelSelector()`, `setShakeMenu()`, `setStatsUrl()`, `setUpdateUrl()`, `startFlexibleUpdate()`, `startPreviewSession()`, `triggerUpdateCheck()`, `unsetChannel()`, `updatePreview()`
- **Events**: `appReady`, `appReloaded`, `breakingAvailable`, `channelPrivate`, `download`, `downloadComplete`, `downloadFailed`, `majorAvailable`, `noNeedUpdate`, `onFlexibleUpdateStateChange`, `set`, `setNext`, `updateAvailable`, `updateCheckResult`, `updateFailed`
- **Plugin config keys** (`Updater`): none in `definitions.ts`
- **Docs**: https://capgo.app/docs/plugins/updater/
- **Repository**: https://github.com/Cap-go/cordova-updater

## Native Purchases

- **Package**: `@capgo/native-purchases`
- **Purpose**: In-app Subscriptions Made Easy
- **Install**:

```bash
npm install @capgo/native-purchases
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `acknowledgePurchase()`, `configure()`, `consumePurchase()`, `finishTransaction()`, `getAppTransaction()`, `getPluginVersion()`, `getProduct()`, `getProducts()`, `getPurchases()`, `getStorefront()`, `getUnfinishedTransactions()`, `isBillingSupported()`, `isEntitledToOldBusinessModel()`, `manageSubscriptions()`, `presentOfferCodeRedeemSheet()`, `purchaseProduct()`, `restorePurchases()`
- **Events**: `transactionUpdated`, `transactionVerificationFailed`
- **Plugin config keys** (`NativePurchases`): none in `definitions.ts`

- **Versions reviewed**: `8.7.0` to `8.9.9`
- **Methods added**: `configure()`, `finishTransaction()`, `getUnfinishedTransactions()`
- **Docs**: https://capgo.app/docs/plugins/native-purchases/
- **Repository**: https://github.com/Cap-go/capacitor-native-purchases
