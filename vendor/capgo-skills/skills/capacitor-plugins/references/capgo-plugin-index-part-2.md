# Capgo Plugin Index, part 2 of 4

Packages `@capgo/capacitor-file-picker` to `@capgo/capacitor-native-audio`. See [capgo-plugin-index.md](capgo-plugin-index.md) for every package and its part.

## File Picker

- **Package**: `@capgo/capacitor-file-picker`
- **Purpose**: File picker Capacitor plugin - Pick files, images, videos, and directories
- **Install**:

```bash
npm install @capgo/capacitor-file-picker
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `checkPermissions()`, `convertHeicToJpeg()`, `copyFile()`, `getPluginVersion()`, `pickDirectory()`, `pickFiles()`, `pickImages()`, `pickMedia()`, `pickVideos()`, `requestPermissions()`
- **Events**: `pickerDismissed`
- **Plugin config keys** (`FilePicker`): none in `definitions.ts`

- **Versions reviewed**: `8.1.11` to `8.2.7`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/file-picker/
- **Repository**: https://github.com/Cap-go/capacitor-file-picker

## File Sharer

- **Package**: `@capgo/capacitor-file-sharer`
- **Purpose**: Capacitor plugin for sharing and saving files on Android, iOS, and Web.
- **Install**:

```bash
npm install @capgo/capacitor-file-sharer
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `save()`, `share()`
- **Events**: none
- **Plugin config keys** (`FileSharer`): none in `definitions.ts`

- **Versions reviewed**: `8.1.9` to `8.1.16`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/file-sharer/
- **Repository**: https://github.com/Cap-go/capacitor-file-sharer

## Firebase Analytics

- **Package**: `@capgo/capacitor-firebase-analytics`
- **Purpose**: Capacitor plugin for Firebase Analytics.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-analytics
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getAppInstanceId()`, `getPluginVersion()`, `getSessionId()`, `initiateOnDeviceConversionMeasurementWithEmailAddress()`, `initiateOnDeviceConversionMeasurementWithHashedEmailAddress()`, `initiateOnDeviceConversionMeasurementWithHashedPhoneNumber()`, `initiateOnDeviceConversionMeasurementWithPhoneNumber()`, `isEnabled()`, `logEvent()`, `logTransaction()`, `resetAnalyticsData()`, `setConsent()`, `setCurrentScreen()`, `setEnabled()`, `setSessionTimeoutDuration()`, `setUserId()`, `setUserProperty()`
- **Events**: none
- **Plugin config keys** (`FirebaseAnalytics`): none in `definitions.ts`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `getPluginVersion()`, `logTransaction()`
- **Docs**: https://capgo.app/docs/plugins/firebase-analytics/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/analytics`, branch `main`)

## Firebase App

- **Package**: `@capgo/capacitor-firebase-app`
- **Purpose**: Capacitor plugin for Firebase App.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-app
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getName()`, `getOptions()`, `getPluginVersion()`
- **Events**: none
- **Plugin config keys** (`FirebaseApp`): none in `definitions.ts`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `getPluginVersion()`
- **Docs**: https://capgo.app/docs/plugins/firebase-app/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/app`, branch `main`)

## Firebase App Check

- **Package**: `@capgo/capacitor-firebase-app-check`
- **Purpose**: Capacitor plugin for Firebase App Check.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-app-check
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `getToken()`, `initialize()`, `setTokenAutoRefreshEnabled()`
- **Events**: `tokenChanged`
- **Plugin config keys** (`FirebaseAppCheck`): none in `definitions.ts`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `getPluginVersion()`
- **Docs**: https://capgo.app/docs/plugins/firebase-app-check/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/appcheck`, branch `main`)

## Firebase Authentication

- **Package**: `@capgo/capacitor-firebase-authentication`
- **Purpose**: Capacitor plugin for Firebase Authentication.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-authentication
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `applyActionCode()`, `checkAppTrackingTransparencyPermission()`, `confirmPasswordReset()`, `confirmVerificationCode()`, `createUserWithEmailAndPassword()`, `deleteUser()`, `fetchSignInMethodsForEmail()`, `getCurrentUser()`, `getIdToken()`, `getIdTokenResult()`, `getPendingAuthResult()`, `getPluginVersion()`, `getRedirectResult()`, `getTenantId()`, `isSignInWithEmailLink()`, `linkWithApple()`, `linkWithEmailAndPassword()`, `linkWithEmailLink()`, `linkWithFacebook()`, `linkWithGameCenter()`, `linkWithGithub()`, `linkWithGoogle()`, `linkWithMicrosoft()`, `linkWithOpenIdConnect()`, `linkWithPhoneNumber()`, `linkWithPlayGames()`, `linkWithTwitter()`, `linkWithYahoo()`, `reload()`, `requestAppTrackingTransparencyPermission()`, `revokeAccessToken()`, `sendEmailVerification()`, `sendPasswordResetEmail()`, `sendSignInLinkToEmail()`, `setLanguageCode()`, `setPersistence()`, `setTenantId()`, `signInAnonymously()`, `signInWithApple()`, `signInWithCustomToken()`, `signInWithEmailAndPassword()`, `signInWithEmailLink()`, `signInWithFacebook()`, `signInWithGameCenter()`, `signInWithGithub()`, `signInWithGoogle()`, `signInWithMicrosoft()`, `signInWithOpenIdConnect()`, `signInWithPhoneNumber()`, `signInWithPlayGames()`, `signInWithTwitter()`, `signInWithYahoo()`, `signOut()`, `unlink()`, `updateEmail()`, `updatePassword()`, `updateProfile()`, `useAppLanguage()`, `useEmulator()`, `verifyBeforeUpdateEmail()`
- **Events**: `authStateChange`, `idTokenChange`, `phoneCodeSent`, `phoneVerificationCompleted`, `phoneVerificationFailed`
- **Plugin config keys** (`FirebaseAuthentication`): `authDomain`, `providers`, `skipNativeAuth`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `getPluginVersion()`
- **Docs**: https://capgo.app/docs/plugins/firebase-authentication/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/authentication`, branch `main`)

## Firebase Crashlytics

- **Package**: `@capgo/capacitor-firebase-crashlytics`
- **Purpose**: Capacitor plugin for Firebase Crashlytics.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-crashlytics
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `crash()`, `deleteUnsentReports()`, `didCrashOnPreviousExecution()`, `getPluginVersion()`, `isEnabled()`, `log()`, `recordException()`, `sendUnsentReports()`, `setCustomKey()`, `setEnabled()`, `setUserId()`
- **Events**: none
- **Plugin config keys** (`FirebaseCrashlytics`): none in `definitions.ts`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `getPluginVersion()`
- **Docs**: https://capgo.app/docs/plugins/firebase-crashlytics/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/crashlytics`, branch `main`)

## Firebase Firestore

- **Package**: `@capgo/capacitor-firebase-firestore`
- **Purpose**: Capacitor plugin for Firebase Cloud Firestore.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-firestore
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `addCollectionGroupSnapshotListener()`, `addCollectionSnapshotListener()`, `addDocument()`, `addDocumentSnapshotListener()`, `clearPersistence()`, `deleteDocument()`, `disableNetwork()`, `disablePersistence()`, `enableNetwork()`, `enablePersistence()`, `getCollection()`, `getCollectionGroup()`, `getCountFromServer()`, `getDocument()`, `removeSnapshotListener()`, `setDocument()`, `updateDocument()`, `useEmulator()`, `writeBatch()`
- **Events**: none
- **Plugin config keys** (`FirebaseFirestore`): `databaseId`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `disablePersistence()`, `enablePersistence()`
- **Config keys added** (`FirebaseFirestore`): `databaseId`
- **Docs**: https://capgo.app/docs/plugins/firebase-firestore/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/firestore`, branch `main`)

## Firebase Functions

- **Package**: `@capgo/capacitor-firebase-functions`
- **Purpose**: Capacitor plugin for Firebase Cloud Functions.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-functions
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `callByName()`, `callByUrl()`, `getPluginVersion()`, `useEmulator()`
- **Events**: none
- **Plugin config keys** (`FirebaseFunctions`): none in `definitions.ts`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `getPluginVersion()`
- **Docs**: https://capgo.app/docs/plugins/firebase-functions/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/functions`, branch `main`)

## Firebase Messaging

- **Package**: `@capgo/capacitor-firebase-messaging`
- **Purpose**: Capacitor plugin for Firebase Cloud Messaging (FCM).
- **Install**:

```bash
npm install @capgo/capacitor-firebase-messaging
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `checkPermissions()`, `createChannel()`, `deleteChannel()`, `deleteToken()`, `getDeliveredNotifications()`, `getPluginVersion()`, `getToken()`, `isSupported()`, `listChannels()`, `removeAllDeliveredNotifications()`, `removeDeliveredNotifications()`, `requestPermissions()`, `subscribeToTopic()`, `unsubscribeFromTopic()`
- **Events**: `apnsTokenReceived`, `notificationActionPerformed`, `notificationReceived`, `tokenReceived`
- **Plugin config keys** (`FirebaseMessaging`): `presentationOptions`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `getPluginVersion()`
- **Events added**: `apnsTokenReceived`
- **Docs**: https://capgo.app/docs/plugins/firebase-messaging/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/messaging`, branch `main`)

## Firebase Performance

- **Package**: `@capgo/capacitor-firebase-performance`
- **Purpose**: Capacitor plugin for Firebase Performance Monitoring.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-performance
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getAttribute()`, `getAttributes()`, `getMetric()`, `getPluginVersion()`, `incrementMetric()`, `isEnabled()`, `putAttribute()`, `putMetric()`, `record()`, `removeAttribute()`, `setEnabled()`, `startTrace()`, `stopTrace()`
- **Events**: none
- **Plugin config keys** (`FirebasePerformance`): none in `definitions.ts`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `getPluginVersion()`
- **Docs**: https://capgo.app/docs/plugins/firebase-performance/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/performance`, branch `main`)

## Firebase Remote Config

- **Package**: `@capgo/capacitor-firebase-remote-config`
- **Purpose**: Capacitor plugin for Firebase Remote Config.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-remote-config
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `activate()`, `addConfigUpdateListener()`, `fetchAndActivate()`, `fetchConfig()`, `getAll()`, `getBoolean()`, `getInfo()`, `getNumber()`, `getPluginVersion()`, `getString()`, `removeConfigUpdateListener()`, `setDefaults()`, `setMinimumFetchInterval()`, `setSettings()`
- **Events**: none
- **Plugin config keys** (`FirebaseRemoteConfig`): none in `definitions.ts`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `getAll()`, `getPluginVersion()`, `setDefaults()`
- **Docs**: https://capgo.app/docs/plugins/firebase-remote-config/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/remote-config`, branch `main`)

## Firebase Storage

- **Package**: `@capgo/capacitor-firebase-storage`
- **Purpose**: Capacitor plugin for Firebase Cloud Storage.
- **Install**:

```bash
npm install @capgo/capacitor-firebase-storage
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `deleteFile()`, `downloadFile()`, `getDownloadUrl()`, `getMetadata()`, `getPluginVersion()`, `listFiles()`, `updateMetadata()`, `uploadFile()`, `useEmulator()`
- **Events**: none
- **Plugin config keys** (`FirebaseStorage`): none in `definitions.ts`

- **Versions reviewed**: `analytics/v8.0.2` to `firestore/v8.3.1`
- **Methods added**: `downloadFile()`, `getPluginVersion()`
- **Docs**: https://capgo.app/docs/plugins/firebase-storage/
- **Repository**: https://github.com/Cap-go/capacitor-firebase (package path: `packages/storage`, branch `main`)

## Flash

- **Package**: `@capgo/capacitor-flash`
- **Purpose**: Switch the Flashlight / Torch of your device.
- **Install**:

```bash
npm install @capgo/capacitor-flash
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `isAvailable()`, `isSwitchedOn()`, `switchOff()`, `switchOn()`, `toggle()`
- **Events**: none
- **Plugin config keys** (`Flash`): none in `definitions.ts`

- **Versions reviewed**: `8.0.38` to `8.0.51`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/flash/
- **Repository**: https://github.com/Cap-go/capacitor-flash

## Gtm

- **Package**: `@capgo/capacitor-gtm`
- **Purpose**: Google Tag manager plugin for Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-gtm
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `getValue()`, `initialize()`, `push()`, `reset()`, `setUserProperty()`
- **Events**: none
- **Plugin config keys** (`Gtm`): none in `definitions.ts`

- **Versions reviewed**: `8.0.37` to `8.0.48`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/gtm/
- **Repository**: https://github.com/Cap-go/capacitor-gtm

## Health

- **Package**: `@capgo/capacitor-health`
- **Purpose**: Capacitor plugin to interact with data from Apple HealthKit and Health Connect
- **Install**:

```bash
npm install @capgo/capacitor-health
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `checkAuthorization()`, `getPluginVersion()`, `isAvailable()`, `openHealthConnectSettings()`, `queryAggregated()`, `queryWorkouts()`, `readSamples()`, `requestAuthorization()`, `saveSample()`, `showPrivacyPolicy()`
- **Events**: none
- **Plugin config keys** (`Health`): none in `definitions.ts`

- **Versions reviewed**: `8.10.6` to `8.12.1`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/health/
- **Repository**: https://github.com/Cap-go/capacitor-health

## Home Indicator

- **Package**: `@capgo/capacitor-home-indicator`
- **Purpose**: hide and show home button indicator in Capacitor app
- **Install**:

```bash
npm install @capgo/capacitor-home-indicator
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getPluginVersion()`, `hide()`, `isHidden()`, `show()`
- **Events**: none
- **Plugin config keys** (`HomeIndicator`): none in `definitions.ts`

- **Versions reviewed**: `8.0.42` to `8.1.4`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/home-indicator/
- **Repository**: https://github.com/Cap-go/capacitor-home-indicator

## Ibeacon

- **Package**: `@capgo/capacitor-ibeacon`
- **Purpose**: iBeacon plugin for Capacitor - proximity detection and beacon region monitoring
- **Install**:

```bash
npm install @capgo/capacitor-ibeacon
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `enableARMAFilter()`, `enableBackgroundMode()`, `getAuthorizationStatus()`, `getPluginVersion()`, `isBluetoothEnabled()`, `isRangingAvailable()`, `requestAlwaysAuthorization()`, `requestWhenInUseAuthorization()`, `setBackgroundScanPeriod()`, `startAdvertising()`, `startMonitoringForRegion()`, `startRangingBeaconsInRegion()`, `stopAdvertising()`, `stopMonitoringForRegion()`, `stopRangingBeaconsInRegion()`
- **Events**: `didDetermineStateForRegion`, `didEnterRegion`, `didExitRegion`, `didRangeBeacons`, `monitoringDidFailForRegion`
- **Plugin config keys** (`Ibeacon`): none in `definitions.ts`

- **Versions reviewed**: `8.1.34` to `8.1.48`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/ibeacon/
- **Repository**: https://github.com/Cap-go/capacitor-ibeacon

## Icloud Kv

- **Package**: `@capgo/capacitor-icloud-kv`
- **Purpose**: Capacitor plugin to keep small app state in iCloud key-value storage on iOS and Android Backup on Android, so it survives a new phone.
- **Install**:

```bash
npm install @capgo/capacitor-icloud-kv
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `get()`, `getAll()`, `getPluginVersion()`, `isAvailable()`, `remove()`, `set()`, `synchronize()`
- **Events**: `change`
- **Plugin config keys** (`IcloudKv`): none in `definitions.ts`

- **Versions reviewed**: `8.1.0` to `8.1.2`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/icloud-kv/
- **Repository**: https://github.com/Cap-go/capacitor-icloud-kv

## In App Review

- **Package**: `@capgo/capacitor-in-app-review`
- **Purpose**: Prompt users to submit app store ratings and reviews without leaving your app
- **Install**:

```bash
npm install @capgo/capacitor-in-app-review
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `requestReview()`
- **Events**: none
- **Plugin config keys** (`InAppReview`): none in `definitions.ts`

- **Versions reviewed**: `8.2.3` to `8.2.9`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/in-app-review/
- **Repository**: https://github.com/Cap-go/capacitor-in-app-review

## Inappbrowser

- **Package**: `@capgo/capacitor-inappbrowser`
- **Purpose**: Capacitor plugin in app browser
- **Install**:

```bash
npm install @capgo/capacitor-inappbrowser
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `bringToFront()`, `clearAllBrowsingData()`, `clearAllCookies()`, `clearCache()`, `clearCookies()`, `close()`, `dispatchInputEvent()`, `executeScript()`, `getCookies()`, `getFullscreen()`, `goBack()`, `handleProxyRequest()`, `hide()`, `open()`, `openSecureWindow()`, `openWebView()`, `postMessage()`, `reload()`, `sendToBack()`, `setEnabledSafeBottomMargin()`, `setEnabledSafeTopMargin()`, `setFullscreen()`, `setUrl()`, `show()`, `takeScreenshot()`, `updateDimensions()`
- **Events**: `browserPageLoadProgress`, `browserPageLoadStart`, `browserPageLoaded`, `buttonNearDoneClick`, `closeEvent`, `confirmBtnClicked`, `consoleMessage`, `customSchemeIntercepted`, `downloadCompleted`, `downloadFailed`, `fullscreenChange`, `hideEvent`, `messageFromWebview`, `pageLoadError`, `popupWindowOpened`, `proxyRequest`, `screenshotTaken`, `urlChangeEvent`
- **Plugin config keys** (`Inappbrowser`): none in `definitions.ts`

- **Versions reviewed**: `8.16.6` to `8.27.6`
- **Methods added**: `getFullscreen()`, `setFullscreen()`
- **Events added**: `fullscreenChange`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources/,Package.swift,CapgoCapacitorInappbrowser.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources/,Package.swift,CapgoCapacitorInappbrowser.podspec,scripts/configure-http-proxy-swizzle.mjs
- **Docs**: https://capgo.app/docs/plugins/inappbrowser/
- **Repository**: https://github.com/Cap-go/capacitor-inappbrowser

## Incoming Call Kit

- **Package**: `@capgo/capacitor-incoming-call-kit`
- **Purpose**: Capacitor plugin for native incoming call UI with Android full-screen notifications and iOS CallKit.
- **Install**:

```bash
npm install @capgo/capacitor-incoming-call-kit
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `checkPermissions()`, `endAllCalls()`, `endCall()`, `getActiveCalls()`, `getPluginVersion()`, `requestFullScreenIntentPermission()`, `requestPermissions()`, `showIncomingCall()`
- **Events**: `callAccepted`, `callDeclined`, `callEnded`, `callTimedOut`, `incomingCallDisplayed`
- **Plugin config keys** (`IncomingCallKit`): none in `definitions.ts`

- **Versions reviewed**: `8.2.7` to `8.2.14`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/incoming-call-kit/
- **Repository**: https://github.com/Cap-go/capacitor-incoming-call-kit

## Install Referrer

- **Package**: `@capgo/capacitor-install-referrer`
- **Purpose**: Capacitor plugin for reading Google Play install referrer and Apple AdServices attribution.
- **Install**:

```bash
npm install @capgo/capacitor-install-referrer
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `GetReferrer()`, `getPluginVersion()`, `getReferrer()`
- **Events**: none
- **Plugin config keys** (`InstallReferrer`): none in `definitions.ts`

- **Versions reviewed**: `8.1.9` to `8.1.15`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/install-referrer/
- **Repository**: https://github.com/Cap-go/capacitor-install-referrer

## Intent Launcher

- **Package**: `@capgo/capacitor-intent-launcher`
- **Purpose**: Capacitor plugin to launch Android intents and open system settings screens on Android and iOS.
- **Install**:

```bash
npm install @capgo/capacitor-intent-launcher
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getApplicationIconAsync()`, `getPluginVersion()`, `openApplication()`, `openIOSSettings()`, `startActivityAsync()`
- **Events**: none
- **Plugin config keys** (`IntentLauncher`): none in `definitions.ts`

- **Versions reviewed**: `8.3.29` to `8.3.41`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/intent-launcher/
- **Repository**: https://github.com/Cap-go/capacitor-intent-launcher

## Intercom

- **Package**: `@capgo/capacitor-intercom`
- **Purpose**: Intercom Capacitor plugin
- **Install**:

```bash
npm install @capgo/capacitor-intercom
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `displayArticle()`, `displayCarousel()`, `displayHelpCenter()`, `displayInAppMessages()`, `displayLauncher()`, `displayMessageComposer()`, `displayMessenger()`, `displaySurvey()`, `getUnreadConversationCount()`, `hideInAppMessages()`, `hideLauncher()`, `hideMessenger()`, `loadWithKeys()`, `logEvent()`, `logout()`, `receivePush()`, `registerIdentifiedUser()`, `registerUnidentifiedUser()`, `sendPushTokenToIntercom()`, `setBottomPadding()`, `setUserHash()`, `setUserJwt()`, `updateUser()`
- **Events**: `unreadCountDidChange`, `windowDidHide`, `windowDidShow`
- **Plugin config keys** (`Intercom`): none in `definitions.ts`

- **Versions reviewed**: `8.1.12` to `8.2.3`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/intercom/
- **Repository**: https://github.com/Cap-go/capacitor-intercom

## Intune

- **Package**: `@capgo/capacitor-intune`
- **Purpose**: Capacitor plugin for Microsoft Intune MAM enrollment, app protection policies, app config, and MSAL authentication.
- **Install**:

```bash
npm install @capgo/capacitor-intune
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `acquireToken()`, `acquireTokenSilent()`, `appConfig()`, `deRegisterAndUnenrollAccount()`, `displayDiagnosticConsole()`, `enrolledAccount()`, `getPolicy()`, `groupName()`, `loginAndEnrollAccount()`, `logoutOfAccount()`, `registerAndEnrollAccount()`, `sdkVersion()`
- **Events**: `appConfigChange`, `policyChange`
- **Plugin config keys** (`Intune`): none in `definitions.ts`

- **Versions reviewed**: `8.1.2` to `8.1.9`
- **Platform or packaging**: package files: android/src/main/,android/ms-intune-app-sdk-android/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorIntune.podspec -> android/src/main/,android/ms-intune-app-sdk-android/,android/intune-mam-sdk/,android/intune-downlevel-stubs/,android/build.gradle,android/settings.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorIntune.podspec
- **Docs**: https://capgo.app/docs/plugins/intune/
- **Repository**: https://github.com/Cap-go/capacitor-intune

## Is Root

- **Package**: `@capgo/capacitor-is-root`
- **Purpose**: Jailbreak/Root Detection Plugin for Capacitor. Detect Android root, iOS jailbreak, and emulator (when requested).
- **Install**:

```bash
npm install @capgo/capacitor-is-root
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `checkDirPermissions()`, `checkExecutingCommands()`, `checkForBusyBoxBinary()`, `checkForDangerousProps()`, `checkForRWPaths()`, `checkForRootNative()`, `checkForSuBinary()`, `checkGeneric()`, `checkGenymotion()`, `checkGoogleSDK()`, `checkInstalledPackages()`, `checkSuExists()`, `checkforOverTheAirCertificates()`, `detectPotentiallyDangerousApps()`, `detectRootCloakingApps()`, `detectRootManagementApps()`, `detectTestKeys()`, `doesSuperuserApkExist()`, `getPluginVersion()`, `isExistBuildTags()`, `isExistSUPath()`, `isRooted()`, `isRootedWithBusyBox()`, `isRootedWithBusyBoxWithEmulator()`, `isRootedWithEmulator()`, `isRunningOnEmulator()`, `isSelinuxFlagInEnabled()`, `simpleCheckBuild()`, `simpleCheckEmulator()`, `simpleCheckQRREFPH()`, `simpleCheckSDKBF86()`, `togetDeviceInfo()`
- **Events**: none
- **Plugin config keys** (`IsRoot`): none in `definitions.ts`

- **Versions reviewed**: `8.1.17` to `8.2.6`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorIsRoot.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorIsRoot.podspec description: Jailbreak/Root Detection Plugin for Capacitor. Detect Android root, iOS jailbreak, and emulator (when requested).
- **Docs**: https://capgo.app/docs/plugins/is-root/
- **Repository**: https://github.com/Cap-go/capacitor-is-root

## Ivs Player

- **Package**: `@capgo/capacitor-ivs-player`
- **Purpose**: Ivs player for capacitor app
- **Install**:

```bash
npm install @capgo/capacitor-ivs-player
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `cast()`, `create()`, `delete()`, `getAutoQuality()`, `getBackgroundState()`, `getCastStatus()`, `getFrame()`, `getMute()`, `getPip()`, `getPlayerPosition()`, `getPluginVersion()`, `getQualities()`, `getQuality()`, `getState()`, `getUrl()`, `pause()`, `setAutoQuality()`, `setBackgroundState()`, `setFrame()`, `setMute()`, `setPip()`, `setPlayerPosition()`, `setQuality()`, `start()`
- **Events**: `closePip`, `expandPip`, `onCastStatus`, `onCues`, `onDuration`, `onError`, `onQuality`, `onRebuffering`, `onSeekCompleted`, `onState`, `onVideoSize`, `startPip`, `stopPip`
- **Plugin config keys** (`IvsPlayer`): none in `definitions.ts`

- **Versions reviewed**: `8.0.33` to `8.0.44`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/ivs-player/
- **Repository**: https://github.com/Cap-go/capacitor-ivs-player

## Jw Player

- **Package**: `@capgo/capacitor-jw-player`
- **Purpose**: Playes videos from jwplayer.com
- **Install**:

```bash
npm install @capgo/capacitor-jw-player
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `currentPlaylist()`, `getAudioTracks()`, `getCaptions()`, `getCurrentAudioTrack()`, `getCurrentCaptions()`, `getPosition()`, `getState()`, `initialize()`, `loadPlaylist()`, `loadPlaylistWithItems()`, `pause()`, `play()`, `resume()`, `seekTo()`, `setCurrentAudioTrack()`, `setCurrentCaptions()`, `setPlaylistIndex()`, `setSpeed()`, `setVolume()`, `stop()`
- **Events**: none
- **Plugin config keys** (`JwPlayer`): none in `definitions.ts`

- **Versions reviewed**: `8.0.47` to `8.0.62`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/jw-player/
- **Repository**: https://github.com/Cap-go/capacitor-jw-player

## Keep Awake

- **Package**: `@capgo/capacitor-keep-awake`
- **Purpose**: Prevent the device screen from dimming or sleeping.
- **Install**:

```bash
npm install @capgo/capacitor-keep-awake
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `allowSleep()`, `getPluginVersion()`, `isKeptAwake()`, `isSupported()`, `keepAwake()`
- **Events**: none
- **Plugin config keys** (`KeepAwake`): none in `definitions.ts`

- **Versions reviewed**: `8.1.15` to `8.1.20`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/keep-awake/
- **Repository**: https://github.com/Cap-go/capacitor-keep-awake

## Launch Navigator

- **Package**: `@capgo/capacitor-launch-navigator`
- **Purpose**: Capacitor plugin which launches native route navigation apps for Android, iOS
- **Install**:

```bash
npm install @capgo/capacitor-launch-navigator
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `clearIconCache()`, `getAppIcons()`, `getAvailableApps()`, `getDefaultApp()`, `getPluginVersion()`, `getSupportedApps()`, `isAppAvailable()`, `navigate()`, `refreshAppIcons()`
- **Events**: none
- **Plugin config keys** (`LaunchNavigator`): none in `definitions.ts`

- **Versions reviewed**: `8.0.35` to `8.1.6`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/launch-navigator/
- **Repository**: https://github.com/Cap-go/capacitor-launch-navigator

## Light Sensor

- **Package**: `@capgo/capacitor-light-sensor`
- **Purpose**: Capacitor plugin for accessing the device light sensor (Android only)
- **Install**:

```bash
npm install @capgo/capacitor-light-sensor
npx cap sync
```

- **Platforms**: Android
- **API methods**: `checkPermissions()`, `getPluginVersion()`, `isAvailable()`, `requestPermissions()`, `start()`, `stop()`
- **Events**: `lightSensorChange`
- **Plugin config keys** (`LightSensor`): none in `definitions.ts`

- **Versions reviewed**: `8.1.17` to `8.1.23`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/light-sensor/
- **Repository**: https://github.com/Cap-go/capacitor-light-sensor

## Live Activities

- **Package**: `@capgo/capacitor-live-activities`
- **Purpose**: Manage iOS Live Activities from Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-live-activities
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `areActivitiesSupported()`, `cleanupImages()`, `endActivity()`, `getAllActivities()`, `getPluginVersion()`, `getTimerState()`, `listImages()`, `pauseTimerSequence()`, `previousTimerStep()`, `removeImage()`, `resumeTimerSequence()`, `saveImage()`, `skipTimerStep()`, `startActivity()`, `startTimerSequence()`, `stopTimerSequence()`, `updateActivity()`
- **Events**: `timerSequenceEvent`
- **Plugin config keys** (`LiveActivities`): none in `definitions.ts`

- **Versions reviewed**: `1.1.4` to `1.3.0`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorLiveActivities.podspec -> android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,ios/WidgetExtension,Package.swift,CapgoCapacitorLiveActivities.podspec,CapgoLiveActivitiesShared.podspec
- **Docs**: https://capgo.app/docs/plugins/live-activities/
- **Repository**: https://github.com/Cap-go/capacitor-live-activities

## Live Reload

- **Package**: `@capgo/capacitor-live-reload`
- **Purpose**: Capacitor plugin to live reload Capacitor apps from a remote Vite dev server.
- **Install**:

```bash
npm install @capgo/capacitor-live-reload
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `configureServer()`, `connect()`, `disconnect()`, `getPluginVersion()`, `getStatus()`, `reload()`, `reloadFile()`
- **Events**: `reloadEvent`, `statusChange`
- **Plugin config keys** (`LiveReload`): none in `definitions.ts`

- **Versions reviewed**: `8.0.6` to `8.0.12`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/live-reload/
- **Repository**: https://github.com/Cap-go/capacitor-live-reload

## Llm

- **Package**: `@capgo/capacitor-llm`
- **Purpose**: Adds support for LLM locally runned for Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-llm
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `createChat()`, `downloadModel()`, `getPluginVersion()`, `getReadiness()`, `sendMessage()`, `setModel()`
- **Events**: `aiFinished`, `downloadProgress`, `generationError`, `readinessChange`, `textFromAi`
- **Plugin config keys** (`Llm`): none in `definitions.ts`

- **Versions reviewed**: `8.1.4` to `8.2.0`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorLlm.podspec -> android/src/main/,android/src/genaiAgentEnabled/,android/src/genaiAgentDisabled/,android/build.gradle,android/gradle.properties,scripts/configure-genai-agent.mjs,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorLlm.podspec
- **Docs**: https://capgo.app/docs/plugins/llm/
- **Repository**: https://github.com/Cap-go/capacitor-llm

## Media Session

- **Package**: `@capgo/capacitor-media-session`
- **Purpose**: Capacitor plugin to expose media session controls of the device
- **Install**:

```bash
npm install @capgo/capacitor-media-session
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getPluginVersion()`, `setActionHandler()`, `setMetadata()`, `setPlaybackState()`, `setPositionState()`
- **Events**: none
- **Plugin config keys** (`MediaSession`): none in `definitions.ts`

- **Versions reviewed**: `8.0.30` to `8.1.8`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/media-session/
- **Repository**: https://github.com/Cap-go/capacitor-media-session

## Mock Location Detector

- **Package**: `@capgo/capacitor-mock-location-detector`
- **Purpose**: Capacitor plugin for detecting simulated GPS locations and developer tooling that enables spoofing apps.
- **Install**:

```bash
npm install @capgo/capacitor-mock-location-detector
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `analyze()`, `getCapabilities()`, `getPluginVersion()`, `openDeveloperSettings()`, `runCheck()`, `startMonitoring()`, `stopMonitoring()`
- **Events**: `locationIntegrityChanged`
- **Plugin config keys** (`MockLocationDetector`): none in `definitions.ts`

- **Versions reviewed**: `8.0.4` to `8.0.10`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/mock-location-detector/
- **Repository**: https://github.com/Cap-go/capacitor-mock-location-detector

## Mqtt

- **Package**: `@capgo/capacitor-mqtt`
- **Purpose**: Capacitor plugin for MQTT connectivity on Android and iOS
- **Install**:

```bash
npm install @capgo/capacitor-mqtt
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `connect()`, `disconnect()`, `publish()`, `subscribe()`
- **Events**: `onConnectComplete`, `onConnectionLost`, `onMessageArrived`
- **Plugin config keys** (`Mqtt`): none in `definitions.ts`

- **Versions reviewed**: `8.1.11` to `8.1.16`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/capacitor-mqtt/
- **Repository**: https://github.com/Cap-go/capacitor-mqtt

## Mute

- **Package**: `@capgo/capacitor-mute`
- **Purpose**: Detect if the mute switch is enabled/disabled on a device
- **Install**:

```bash
npm install @capgo/capacitor-mute
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `isMuted()`
- **Events**: none
- **Plugin config keys** (`Mute`): none in `definitions.ts`

- **Versions reviewed**: `8.1.4` to `8.1.18`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/mute/
- **Repository**: https://github.com/Cap-go/capacitor-mute

## Mux Player

- **Package**: `@capgo/capacitor-mux-player`
- **Purpose**: Native Mux Player SDK to play video on IOS and Android
- **Install**:

```bash
npm install @capgo/capacitor-mux-player
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `dismiss()`, `isActive()`, `play()`
- **Events**: none
- **Plugin config keys** (`MuxPlayer`): none in `definitions.ts`

- **Versions reviewed**: `8.0.18` to `8.1.2`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/mux-player/
- **Repository**: https://github.com/Cap-go/capacitor-mux-player

## Native Audio

- **Package**: `@capgo/capacitor-native-audio`
- **Purpose**: A native plugin for native audio engine
- **Install**:

```bash
npm install @capgo/capacitor-native-audio
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `clearCache()`, `clearQueue()`, `configure()`, `deinitPlugin()`, `getAudioRoute()`, `getCurrentTime()`, `getDuration()`, `getPlaybackState()`, `getPluginVersion()`, `getQueueState()`, `getRate()`, `isPlaying()`, `isPreloaded()`, `loop()`, `pause()`, `play()`, `playOnce()`, `preload()`, `queueNext()`, `queuePrevious()`, `queueSelect()`, `resume()`, `setCurrentTime()`, `setDebugMode()`, `setEarpiece()`, `setQueue()`, `setRate()`, `setSpeaker()`, `setVolume()`, `stop()`, `unload()`
- **Events**: `audioRouteChange`, `complete`, `currentTime`, `playbackState`, `progress`, `queueChange`
- **Plugin config keys** (`NativeAudio`): none in `definitions.ts`

- **Versions reviewed**: `8.4.25` to `8.5.1`
- **Methods added**: `clearQueue()`, `getAudioRoute()`, `getPlaybackState()`, `getQueueState()`, `getRate()`, `queueNext()`, `queuePrevious()`, `queueSelect()`, `setEarpiece()`, `setQueue()`, `setSpeaker()`
- **Events added**: `audioRouteChange`, `progress`, `queueChange`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorNativeAudio.podspec,scripts/configure-dependencies.js -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorNativeAudio.podspec,scripts/configure-dependencies.js
- **Docs**: https://capgo.app/docs/plugins/native-audio/
- **Repository**: https://github.com/Cap-go/capacitor-native-audio
