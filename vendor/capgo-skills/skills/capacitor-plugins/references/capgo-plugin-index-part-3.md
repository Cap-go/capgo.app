# Capgo Plugin Index, part 3 of 4

Packages `@capgo/capacitor-native-biometric` to `@capgo/capacitor-twilio-voice`. See [capgo-plugin-index.md](capgo-plugin-index.md) for every package and its part.

## Native Biometric

- **Package**: `@capgo/capacitor-native-biometric`
- **Purpose**: This plugin gives access to the native biometric apis for android and iOS
- **Install**:

```bash
npm install @capgo/capacitor-native-biometric
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `deleteCredentials()`, `deleteData()`, `getCredentials()`, `getData()`, `getPluginVersion()`, `getSecureCredentials()`, `getSecureData()`, `isAvailable()`, `isCredentialsSaved()`, `isDataSaved()`, `setCredentials()`, `setData()`, `verifyIdentity()`
- **Events**: `biometryChange`
- **Plugin config keys** (`NativeBiometric`): none in `definitions.ts`

- **Versions reviewed**: `8.6.7` to `8.9.2`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorNativeBiometric.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorNativeBiometric.podspec
- **Docs**: https://capgo.app/docs/plugins/native-biometric/
- **Repository**: https://github.com/Cap-go/capacitor-native-biometric

## Native Loader

- **Package**: `@capgo/capacitor-native-loader`
- **Purpose**: Capacitor plugin for native animated loaders, fullscreen overlays, Lottie assets, and WebView resizing.
- **Install**:

```bash
npm install @capgo/capacitor-native-loader
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `configure()`, `getPluginVersion()`, `getState()`, `hide()`, `hideAll()`, `resetWebViewLayout()`, `setProgress()`, `setWebViewLayout()`, `show()`, `update()`
- **Events**: none
- **Plugin config keys** (`NativeLoader`): none in `definitions.ts`

- **Versions reviewed**: `8.1.5` to `8.1.11`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/native-loader/
- **Repository**: https://github.com/Cap-go/capacitor-native-loader

## Native Map

- **Package**: `@capgo/capacitor-native-map`
- **Purpose**: Native maps for Capacitor: Google Maps on Android, Apple MapKit on iOS, Google Maps JS on web
- **Install**:

```bash
npm install @capgo/capacitor-native-map
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `addCircles()`, `addMarker()`, `addMarkers()`, `addPolygons()`, `addPolylines()`, `addTileOverlay()`, `create()`, `destroy()`, `disableClustering()`, `disableTouch()`, `dispatchMapEvent()`, `enableAccessibilityElements()`, `enableClustering()`, `enableCurrentLocation()`, `enableIndoorMaps()`, `enableTouch()`, `enableTrafficLayer()`, `fitBounds()`, `getMapBounds()`, `getMapType()`, `hide()`, `mapBoundsContains()`, `mapBoundsExtend()`, `onDisplay()`, `onResize()`, `onScroll()`, `removeCircles()`, `removeMarker()`, `removeMarkers()`, `removePolygons()`, `removePolylines()`, `removeTileOverlay()`, `setCamera()`, `setMapType()`, `setPadding()`, `show()`, `updateLayout()`
- **Events**: none
- **Plugin config keys** (`NativeMap`): none in `definitions.ts`

- **Versions reviewed**: `8.1.0` to `8.1.2`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorNativeMap.podspec,assets/readme-demo.webp,assets/readme-screenshot-ios.webp,assets/readme-screenshot-android.webp,assets/github-social-preview.png,assets/github-social-template.svg -> android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorNativeMap.podspec,assets/readme-demo-ios.webp,assets/readme-demo-android.webp,assets/readme-screenshot-ios.webp,assets/readme-screenshot-android.webp,assets/github-social-preview.png,assets/github-social-template.svg
- **Docs**: https://capgo.app/docs/plugins/native-map/
- **Repository**: https://github.com/Cap-go/capacitor-native-map

## Native Market

- **Package**: `@capgo/capacitor-native-market`
- **Purpose**: A native market plugin for linking to google play or app store.
- **Install**:

```bash
npm install @capgo/capacitor-native-market
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `openCollection()`, `openDevPage()`, `openEditorChoicePage()`, `openStoreListing()`, `search()`
- **Events**: none
- **Plugin config keys** (`NativeMarket`): none in `definitions.ts`

- **Versions reviewed**: `8.0.42` to `8.0.57`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/native-market/
- **Repository**: https://github.com/Cap-go/capacitor-native-market

## Native Navigation

- **Package**: `@capgo/capacitor-native-navigation`
- **Purpose**: Capacitor plugin for native navbar, tabbar, safe-area handling, and WebView snapshot transitions.
- **Install**:

```bash
npm install @capgo/capacitor-native-navigation
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `beginTransition()`, `configure()`, `endPullToRefresh()`, `finishTransition()`, `getPluginVersion()`, `reportNavbarScroll()`, `setNavbar()`, `setPullToRefresh()`, `setTabbar()`
- **Events**: `hingeChanged`, `navbarBack`, `navbarItemTap`, `navbarSearch`, `navbarSegmentSelect`, `pullToRefresh`, `safeAreaChanged`, `tabSelect`, `transitionEnd`, `transitionStart`, `verticalBarChanged`
- **Plugin config keys** (`NativeNavigation`): none in `definitions.ts`

- **Versions reviewed**: `8.3.1` to `8.16.1`
- **Methods added**: `endPullToRefresh()`, `reportNavbarScroll()`, `setPullToRefresh()`
- **Events added**: `hingeChanged`, `navbarSearch`, `navbarSegmentSelect`, `pullToRefresh`, `verticalBarChanged`
- **Docs**: https://capgo.app/docs/plugins/native-navigation/
- **Repository**: https://github.com/Cap-go/capacitor-native-navigation

## Nativegeocoder

- **Package**: `@capgo/capacitor-nativegeocoder`
- **Purpose**: Capacitor plugin for native forward and reverse geocoding
- **Install**:

```bash
npm install @capgo/capacitor-nativegeocoder
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `forwardGeocode()`, `getPluginVersion()`, `reverseGeocode()`
- **Events**: none
- **Plugin config keys** (`Nativegeocoder`): none in `definitions.ts`

- **Versions reviewed**: `8.0.45` to `8.0.61`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/nativegeocoder/
- **Repository**: https://github.com/Cap-go/capacitor-nativegeocoder

## Navigation Bar

- **Package**: `@capgo/capacitor-navigation-bar`
- **Purpose**: Capacitor plugin Set navigation bar color for android lollipop and higher
- **Install**:

```bash
npm install @capgo/capacitor-navigation-bar
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getNavigationBarColor()`, `getPluginVersion()`, `hide()`, `setNavigationBarColor()`, `show()`
- **Events**: none
- **Plugin config keys** (`NavigationBar`): `color`, `dividerColor`, `style`

- **Versions reviewed**: `8.2.7` to `8.2.20`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/navigation-bar/
- **Repository**: https://github.com/Cap-go/capacitor-navigation-bar

## Neon

- **Package**: `@capgo/capacitor-neon`
- **Purpose**: Native Neon Auth and Data API integration for Capacitor: Auth, Database, and JWT access
- **Install**:

```bash
npm install @capgo/capacitor-neon
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `delete()`, `getAnonymousToken()`, `getPluginVersion()`, `getSession()`, `getUser()`, `initialize()`, `insert()`, `refreshSession()`, `select()`, `setSession()`, `signInWithOAuth()`, `signInWithOtp()`, `signInWithPassword()`, `signOut()`, `signUp()`, `update()`, `verifyOtp()`
- **Events**: `authStateChange`
- **Plugin config keys** (`Neon`): none in `definitions.ts`

- **Versions reviewed**: `8.1.0` to `8.1.0`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/neon/
- **Repository**: https://github.com/Cap-go/capacitor-neon

## Network Diagnostics

- **Package**: `@capgo/capacitor-network-diagnostics`
- **Purpose**: Capacitor plugin for native network diagnostics.
- **Install**:

```bash
npm install @capgo/capacitor-network-diagnostics
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getNetworkStatus()`, `getPluginVersion()`, `runDiagnostics()`, `testDownloadSpeed()`, `testPacketLoss()`, `testPort()`, `testUrl()`, `testWebSocket()`
- **Events**: none
- **Plugin config keys** (`NetworkDiagnostics`): none in `definitions.ts`

- **Versions reviewed**: `8.0.9` to `8.0.15`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/network-diagnostics/
- **Repository**: https://github.com/Cap-go/capacitor-network-diagnostics

## Nfc

- **Package**: `@capgo/capacitor-nfc`
- **Purpose**: Native NFC tag discovery, reading and writing for Capacitor apps on iOS and Android.
- **Install**:

```bash
npm install @capgo/capacitor-nfc
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `erase()`, `getPluginVersion()`, `getStatus()`, `isSupported()`, `makeReadOnly()`, `share()`, `showSettings()`, `startScanning()`, `stopScanning()`, `transceive()`, `unshare()`, `write()`
- **Events**: `nfcEvent`, `nfcSessionEnd`, `nfcStateChange`, `tagDiscovered`
- **Plugin config keys** (`Nfc`): none in `definitions.ts`

- **Versions reviewed**: `8.2.6` to `8.3.7`
- **Methods added**: `transceive()`
- **Docs**: https://capgo.app/docs/plugins/nfc/
- **Repository**: https://github.com/Cap-go/capacitor-nfc

## Passkey

- **Package**: `@capgo/capacitor-passkey`
- **Purpose**: Capacitor passkey plugin with a WebAuthn-style shim for Capacitor apps.
- **Install**:

```bash
npm install @capgo/capacitor-passkey
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `autoShimWebAuthn()`, `createCredential()`, `getConfiguration()`, `getCredential()`, `getPluginVersion()`, `isSupported()`
- **Events**: none
- **Plugin config keys** (`Passkey`): none in `definitions.ts`

- **Versions reviewed**: `8.5.1` to `8.5.8`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/passkey/
- **Repository**: https://github.com/Cap-go/capacitor-passkey

## Patch

- **Package**: `@capgo/capacitor-patch`
- **Purpose**: Capacitor plugin for applying vetted Capgo patches during cap sync and cap update.
- **Install**:

```bash
npm install @capgo/capacitor-patch
npx cap sync
```

- **Platforms**: See repository
- **API methods**: See `src/definitions.ts` in the repository
- **Events**: none
- **Plugin config keys** (`Patch`): none in `definitions.ts`

- **Versions reviewed**: `v8.3.4` to `v8.3.10`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/capacitor-patch/
- **Repository**: https://github.com/Cap-go/capacitor-patch

## Pay

- **Package**: `@capgo/capacitor-pay`
- **Purpose**: Capacitor plugin to trigger native payment for iOS(Apple pay) and Android(Google Pay)
- **Install**:

```bash
npm install @capgo/capacitor-pay
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getPluginVersion()`, `isPayAvailable()`, `requestPayment()`, `updateApplePayShipping()`
- **Events**: `applePayShippingContactSelected`, `applePayShippingMethodSelected`
- **Plugin config keys** (`Pay`): none in `definitions.ts`

- **Versions reviewed**: `8.1.17` to `8.2.1`
- **Methods added**: `updateApplePayShipping()`
- **Events added**: `applePayShippingContactSelected`, `applePayShippingMethodSelected`
- **Docs**: https://capgo.app/docs/plugins/pay/
- **Repository**: https://github.com/Cap-go/capacitor-pay

## Pdf Generator

- **Package**: `@capgo/capacitor-pdf-generator`
- **Purpose**: Generate PDF files from HTML strings or URLs on iOS and Android.
- **Install**:

```bash
npm install @capgo/capacitor-pdf-generator
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `fromData()`, `fromURL()`, `getPluginVersion()`
- **Events**: none
- **Plugin config keys** (`PdfGenerator`): none in `definitions.ts`

- **Versions reviewed**: `8.0.36` to `8.0.50`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/pdf-generator/
- **Repository**: https://github.com/Cap-go/capacitor-pdf-generator

## Pdf Viewer

- **Package**: `@capgo/capacitor-pdf-viewer`
- **Purpose**: Capacitor plugin for opening PDFs inside the app.
- **Install**:

```bash
npm install @capgo/capacitor-pdf-viewer
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `close()`, `getCurrentPage()`, `getPageCount()`, `getPluginVersion()`, `goToPage()`, `hide()`, `nextPage()`, `open()`, `previousPage()`, `setZoom()`, `show()`, `updateLayout()`
- **Events**: `close`, `error`, `linkTap`, `load`, `pageChange`, `zoomChange`
- **Plugin config keys** (`PdfViewer`): none in `definitions.ts`

- **Versions reviewed**: `8.2.2` to `8.3.0`
- **Methods added**: `getCurrentPage()`, `getPageCount()`, `hide()`, `nextPage()`, `previousPage()`, `show()`, `updateLayout()`
- **Events added**: `zoomChange`
- **Docs**: https://capgo.app/docs/plugins/pdf-viewer/
- **Repository**: https://github.com/Cap-go/capacitor-pdf-viewer

## Pedometer

- **Package**: `@capgo/capacitor-pedometer`
- **Purpose**: Capacitor plugin for accessing pedometer data including steps, distance, pace, cadence, and floors
- **Install**:

```bash
npm install @capgo/capacitor-pedometer
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `checkPermissions()`, `getMeasurement()`, `getPluginVersion()`, `isAvailable()`, `requestPermissions()`, `startMeasurementUpdates()`, `stopMeasurementUpdates()`
- **Events**: `measurement`
- **Plugin config keys** (`Pedometer`): none in `definitions.ts`

- **Versions reviewed**: `8.0.39` to `8.0.54`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/pedometer/
- **Repository**: https://github.com/Cap-go/capacitor-pedometer

## Permissions

- **Package**: `@capgo/capacitor-permissions`
- **Purpose**: Capacitor plugin for checking and requesting app permissions.
- **Install**:

```bash
npm install @capgo/capacitor-permissions
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `check()`, `checkMultiple()`, `getPluginVersion()`, `openSettings()`, `request()`, `requestMultiple()`, `requestPreciseLocation()`, `shouldShowRationale()`
- **Events**: none
- **Plugin config keys** (`Permissions`): none in `definitions.ts`

- **Versions reviewed**: `8.2.2` to `8.2.8`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/permissions/
- **Repository**: https://github.com/Cap-go/capacitor-permissions

## Persistent Account

- **Package**: `@capgo/capacitor-persistent-account`
- **Purpose**: This plugin allows you to securely store account information for a user in Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-persistent-account
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `readAccount()`, `saveAccount()`
- **Events**: none
- **Plugin config keys** (`PersistentAccount`): none in `definitions.ts`

- **Versions reviewed**: `8.0.37` to `8.0.51`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/persistent-account/
- **Repository**: https://github.com/Cap-go/capacitor-persistent-account

## Persistent Uuid

- **Package**: `@capgo/capacitor-persistent-uuid`
- **Purpose**: Capacitor plugin for a persistent app UUID that survives reinstalls and updates.
- **Install**:

```bash
npm install @capgo/capacitor-persistent-uuid
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getId()`, `getPluginVersion()`, `resetId()`
- **Events**: none
- **Plugin config keys** (`PersistentUuid`): none in `definitions.ts`

- **Versions reviewed**: `8.1.3` to `8.1.10`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/persistent-uuid/
- **Repository**: https://github.com/Cap-go/capacitor-persistent-uuid

## Persona

- **Package**: `@capgo/capacitor-persona`
- **Purpose**: Capacitor plugin for launching Persona Inquiry flows on iOS and Android.
- **Install**:

```bash
npm install @capgo/capacitor-persona
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `startInquiry()`
- **Events**: `inquiryCanceled`, `inquiryComplete`, `inquiryError`
- **Plugin config keys** (`Persona`): none in `definitions.ts`

- **Versions reviewed**: `8.1.1` to `8.2.3`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/persona/
- **Repository**: https://github.com/Cap-go/capacitor-persona

## Photo Library

- **Package**: `@capgo/capacitor-photo-library`
- **Purpose**: Capacitor plugin Displays photo gallery as web page, or boring native screen which you cannot modify but require no authorization
- **Install**:

```bash
npm install @capgo/capacitor-photo-library
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `checkAuthorization()`, `getAlbums()`, `getLibrary()`, `getPhotoUrl()`, `getPluginVersion()`, `getThumbnailUrl()`, `pickMedia()`, `requestAuthorization()`
- **Events**: none
- **Plugin config keys** (`PhotoLibrary`): none in `definitions.ts`

- **Versions reviewed**: `8.0.23` to `8.0.32`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/photo-library/
- **Repository**: https://github.com/Cap-go/capacitor-photo-library

## Pretty Toast

- **Package**: `@capgo/capacitor-pretty-toast`
- **Purpose**: Native-first pretty toast notifications for Capacitor and the web
- **Install**:

```bash
npm install @capgo/capacitor-pretty-toast
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `promise()`
- **Events**: none
- **Plugin config keys** (`PrettyToast`): none in `definitions.ts`

- **Versions reviewed**: `8.1.16` to `8.1.28`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/pretty-toast/
- **Repository**: https://github.com/Cap-go/capacitor-pretty-toast

## Printer

- **Package**: `@capgo/capacitor-printer`
- **Purpose**: Capacitor plugin for printing documents, HTML, PDFs, images and web views
- **Install**:

```bash
npm install @capgo/capacitor-printer
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `printBase64()`, `printFile()`, `printHtml()`, `printIframe()`, `printPdf()`, `printWebView()`
- **Events**: none
- **Plugin config keys** (`Printer`): none in `definitions.ts`

- **Versions reviewed**: `8.1.3` to `8.1.9`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorPrinter.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorPrinter.podspec
- **Docs**: https://capgo.app/docs/plugins/printer/
- **Repository**: https://github.com/Cap-go/capacitor-printer

## Privacy Screen

- **Package**: `@capgo/capacitor-privacy-screen`
- **Purpose**: Protect app content in Android screenshots and obscure the iOS app switcher snapshot.
- **Install**:

```bash
npm install @capgo/capacitor-privacy-screen
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `disable()`, `enable()`, `getPluginVersion()`, `isEnabled()`
- **Events**: none
- **Plugin config keys** (`PrivacyScreen`): none in `definitions.ts`

- **Versions reviewed**: `8.3.9` to `8.3.14`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/privacy-screen/
- **Repository**: https://github.com/Cap-go/capacitor-privacy-screen

## Proximity

- **Package**: `@capgo/capacitor-proximity`
- **Purpose**: Capacitor plugin for enabling proximity monitoring in mobile apps.
- **Install**:

```bash
npm install @capgo/capacitor-proximity
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `disable()`, `enable()`, `getPluginVersion()`, `getStatus()`
- **Events**: none
- **Plugin config keys** (`Proximity`): none in `definitions.ts`

- **Versions reviewed**: `8.1.10` to `8.1.16`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/proximity/
- **Repository**: https://github.com/Cap-go/capacitor-proximity

## Realtimekit

- **Package**: `@capgo/capacitor-realtimekit`
- **Purpose**: Cloudflare Calls integration for Capacitor apps with built-in UI for meetings.
- **Install**:

```bash
npm install @capgo/capacitor-realtimekit
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `initialize()`, `startMeeting()`
- **Events**: none
- **Plugin config keys** (`Realtimekit`): none in `definitions.ts`

- **Versions reviewed**: `8.0.35` to `8.0.45`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/realtimekit/
- **Repository**: https://github.com/Cap-go/capacitor-realtimekit

## Recaptcha

- **Package**: `@capgo/capacitor-recaptcha`
- **Purpose**: Capacitor plugin for generating reCAPTCHA and reCAPTCHA Enterprise tokens.
- **Install**:

```bash
npm install @capgo/capacitor-recaptcha
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `execute()`, `getPluginVersion()`, `load()`
- **Events**: none
- **Plugin config keys** (`Recaptcha`): none in `definitions.ts`

- **Versions reviewed**: `8.1.11` to `8.1.18`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/recaptcha/
- **Repository**: https://github.com/Cap-go/capacitor-recaptcha

## Rich Notifications

- **Package**: `@capgo/capacitor-rich-notifications`
- **Purpose**: Capacitor plugin for local rich notifications with channels, actions, progress, and schedules.
- **Install**:

```bash
npm install @capgo/capacitor-rich-notifications
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `cancel()`, `cancelAll()`, `checkPermission()`, `createChannel()`, `createChannelGroup()`, `deleteChannel()`, `display()`, `getDisplayed()`, `getInitialNotification()`, `getPending()`, `getPluginVersion()`, `registerActions()`, `requestPermission()`, `schedule()`, `setBadge()`
- **Events**: `dismiss`, `press`
- **Plugin config keys** (`RichNotifications`): none in `definitions.ts`

- **Versions reviewed**: `8.2.2` to `8.2.7`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/rich-notifications/
- **Repository**: https://github.com/Cap-go/capacitor-rich-notifications

## Ricoh360

- **Package**: `@capgo/capacitor-ricoh360`
- **Purpose**: Provides an SDK for the Ricoh360 cameras for Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-ricoh360
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `capturePicture()`, `captureVideo()`, `getCameraAsset()`, `getPluginVersion()`, `initialize()`, `listFiles()`, `livePreview()`, `readSettings()`, `sendCommand()`, `setSettings()`, `stopLivePreview()`
- **Events**: none
- **Plugin config keys** (`Ricoh360`): none in `definitions.ts`

- **Versions reviewed**: `8.0.20` to `8.1.3`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/ricoh360-camera/
- **Repository**: https://github.com/Cap-go/capacitor-ricoh360-camera-plugin

## Rudderstack

- **Package**: `@capgo/capacitor-rudderstack`
- **Purpose**: Capacitor plugin for RudderStack analytics, identity, and event tracking.
- **Install**:

```bash
npm install @capgo/capacitor-rudderstack
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `alias()`, `flush()`, `getPluginVersion()`, `group()`, `identify()`, `initialize()`, `optOut()`, `putAdvertisingId()`, `putAnonymousId()`, `putDeviceToken()`, `reset()`, `screen()`, `setAdvertisingId()`, `setAnonymousId()`, `track()`
- **Events**: none
- **Plugin config keys** (`Rudderstack`): none in `definitions.ts`

- **Versions reviewed**: `8.1.11` to `8.1.17`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/rudderstack/
- **Repository**: https://github.com/Cap-go/capacitor-rudderstack

## Screen Orientation

- **Package**: `@capgo/capacitor-screen-orientation`
- **Purpose**: Screen orientation plugin with support for bypassing orientation lock
- **Install**:

```bash
npm install @capgo/capacitor-screen-orientation
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getBarPlacement()`, `getFoldState()`, `getHingeAngle()`, `getPluginVersion()`, `getReservedRegions()`, `getSizeClass()`, `isDeviceFoldable()`, `isOrientationLocked()`, `lock()`, `orientation()`, `setVerticalBarBehavior()`, `startOrientationTracking()`, `stopOrientationTracking()`, `unlock()`
- **Events**: `foldStateChange`, `hingeAngleChange`, `screenOrientationChange`, `sizeClassChange`
- **Plugin config keys** (`ScreenOrientation`): none in `definitions.ts`

- **Versions reviewed**: `8.1.20` to `8.4.3`
- **Methods added**: `getBarPlacement()`, `getFoldState()`, `getHingeAngle()`, `getReservedRegions()`, `getSizeClass()`, `isDeviceFoldable()`, `setVerticalBarBehavior()`
- **Events added**: `foldStateChange`, `hingeAngleChange`, `sizeClassChange`
- **Docs**: https://capgo.app/docs/plugins/screen-orientation/
- **Repository**: https://github.com/Cap-go/capacitor-screen-orientation

## Screen Recorder

- **Package**: `@capgo/capacitor-screen-recorder`
- **Purpose**: Record device's screen
- **Install**:

```bash
npm install @capgo/capacitor-screen-recorder
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`, `start()`, `stop()`
- **Events**: `onStopped`
- **Plugin config keys** (`ScreenRecorder`): none in `definitions.ts`

- **Versions reviewed**: `8.3.8` to `8.4.7`
- **Events added**: `onStopped`
- **Docs**: https://capgo.app/docs/plugins/screen-recorder/
- **Repository**: https://github.com/Cap-go/capacitor-screen-recorder

## Shake

- **Package**: `@capgo/capacitor-shake`
- **Purpose**: Detect shake gesture in device
- **Install**:

```bash
npm install @capgo/capacitor-shake
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`
- **Events**: `shake`
- **Plugin config keys** (`Shake`): none in `definitions.ts`

- **Versions reviewed**: `8.0.40` to `8.0.55`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/shake/
- **Repository**: https://github.com/Cap-go/capacitor-shake

## Share Target

- **Package**: `@capgo/capacitor-share-target`
- **Purpose**: Receive shared content from other apps
- **Install**:

```bash
npm install @capgo/capacitor-share-target
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getPluginVersion()`
- **Events**: `shareReceived`
- **Plugin config keys** (`ShareTarget`): none in `definitions.ts`

- **Versions reviewed**: `8.0.50` to `8.0.65`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/share-target/
- **Repository**: https://github.com/Cap-go/capacitor-share-target

## Sheets

- **Package**: `@capgo/capacitor-sheets`
- **Purpose**: Framework-agnostic swipeable sheets, drawers, dialogs, and scroll primitives for Capacitor apps
- **Install**:

```bash
npm install @capgo/capacitor-sheets
npx cap sync
```

- **Platforms**: Android
- **API methods**: See `src/definitions.ts` in the repository
- **Events**: none
- **Plugin config keys** (`Sheets`): none in `definitions.ts`

- **Versions reviewed**: `v8.0.17` to `v8.2.7`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/sheets/
- **Repository**: https://github.com/Cap-go/capacitor-sheets

## Sim

- **Package**: `@capgo/capacitor-sim`
- **Purpose**: Capacitor plugin to get information from device's sim cards
- **Install**:

```bash
npm install @capgo/capacitor-sim
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `checkPermissions()`, `getPluginVersion()`, `getSimCards()`, `requestPermissions()`
- **Events**: none
- **Plugin config keys** (`Sim`): none in `definitions.ts`

- **Versions reviewed**: `8.0.35` to `8.0.52`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/sim/
- **Repository**: https://github.com/Cap-go/capacitor-sim

## Social Login

- **Package**: `@capgo/capacitor-social-login`
- **Purpose**: All social logins in one plugin
- **Install**:

```bash
npm install @capgo/capacitor-social-login
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `decodeIdToken()`, `getAccessTokenExpirationDate()`, `getAuthorizationCode()`, `getPluginVersion()`, `handleRedirectCallback()`, `initialize()`, `isAccessTokenAvailable()`, `isAccessTokenExpired()`, `isLoggedIn()`, `isRefreshTokenAvailable()`, `login()`, `logout()`, `openAuthSession()`, `openSecureWindow()`, `providerSpecificCall()`, `refresh()`, `refreshToken()`
- **Events**: none
- **Plugin config keys** (`SocialLogin`): none in `definitions.ts`

- **Versions reviewed**: `8.5.7` to `8.7.7`
- **Methods added**: `openAuthSession()`
- **Docs**: https://capgo.app/docs/plugins/social-login/
- **Repository**: https://github.com/Cap-go/capacitor-social-login

## Speech Recognition

- **Package**: `@capgo/capacitor-speech-recognition`
- **Purpose**: Capacitor plugin for comprehensive on-device speech recognition with live partial results.
- **Install**:

```bash
npm install @capgo/capacitor-speech-recognition
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `available()`, `checkPermissions()`, `forceStop()`, `getLastPartialResult()`, `getPluginVersion()`, `getSupportedLanguages()`, `isListening()`, `isOnDeviceRecognitionAvailable()`, `requestPermissions()`, `setPTTState()`, `start()`, `stop()`
- **Events**: `audioLevel`, `endOfSegmentedSession`, `error`, `listeningState`, `partialResults`, `readyForNextSession`, `segmentResults`
- **Plugin config keys** (`SpeechRecognition`): none in `definitions.ts`

- **Versions reviewed**: `8.2.0` to `8.4.6`
- **Events added**: `audioLevel`
- **Docs**: https://capgo.app/docs/plugins/speech-recognition/
- **Repository**: https://github.com/Cap-go/capacitor-speech-recognition

## Speech Synthesis

- **Package**: `@capgo/capacitor-speech-synthesis`
- **Purpose**: Synthesize speech from text with full control over language, voice, pitch, rate, and volume.
- **Install**:

```bash
npm install @capgo/capacitor-speech-synthesis
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `activateAudioSession()`, `cancel()`, `deactivateAudioSession()`, `getLanguages()`, `getPluginVersion()`, `getVoices()`, `initialize()`, `isAvailable()`, `isLanguageAvailable()`, `isSpeaking()`, `isVoiceAvailable()`, `pause()`, `resume()`, `speak()`, `synthesizeToFile()`
- **Events**: `boundary`, `end`, `error`, `start`
- **Plugin config keys** (`SpeechSynthesis`): none in `definitions.ts`

- **Versions reviewed**: `8.0.21` to `8.0.27`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/speech-synthesis/
- **Repository**: https://github.com/Cap-go/capacitor-speech-synthesis

## Ssl Pinning

- **Package**: `@capgo/capacitor-ssl-pinning`
- **Purpose**: Capacitor SSL pinning plugin for Android and iOS that integrates with CapacitorHttp.
- **Install**:

```bash
npm install @capgo/capacitor-ssl-pinning
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `getConfiguration()`, `getPluginVersion()`
- **Events**: none
- **Plugin config keys** (`SslPinning`): none in `definitions.ts`

- **Versions reviewed**: `8.1.9` to `8.1.15`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/ssl-pinning/
- **Repository**: https://github.com/Cap-go/capacitor-ssl-pinning

## Stream Call

- **Package**: `@capgo/capacitor-stream-call`
- **Purpose**: Uses the https://getstream.io/ SDK to implement calling in Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-stream-call
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `acceptCall()`, `call()`, `enableBluetooth()`, `endCall()`, `getCallInfo()`, `getCallStatus()`, `getCurrentUser()`, `getDynamicStreamVideoApikey()`, `getPluginVersion()`, `getRingingCall()`, `isCameraEnabled()`, `joinCall()`, `login()`, `logout()`, `rejectCall()`, `setCameraEnabled()`, `setDynamicStreamVideoApikey()`, `setMicrophoneEnabled()`, `setSpeaker()`, `switchCamera()`, `toggleViews()`
- **Events**: `callEvent`, `incomingCall`
- **Plugin config keys** (`StreamCall`): none in `definitions.ts`

- **Versions reviewed**: `8.0.59` to `8.0.80`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/streamcall/
- **Repository**: https://github.com/Cap-go/capacitor-streamcall

## Stripe Identity

- **Package**: `@capgo/capacitor-stripe-identity`
- **Purpose**: Capacitor plugin for Stripe Identity verification.
- **Install**:

```bash
npm install @capgo/capacitor-stripe-identity
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `create()`, `initialize()`, `present()`
- **Events**: none
- **Plugin config keys** (`StripeIdentity`): none in `definitions.ts`

- **Versions reviewed**: `8.0.4` to `8.0.9`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/stripe-identity/
- **Repository**: https://github.com/Cap-go/capacitor-stripe-identity

## Stripe Pay

- **Package**: `@capgo/capacitor-stripe-pay`
- **Purpose**: Capacitor plugin for Stripe Payment Sheet, Apple Pay, and Google Pay.
- **Install**:

```bash
npm install @capgo/capacitor-stripe-pay
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `confirmPaymentFlow()`, `createApplePay()`, `createGooglePay()`, `createPaymentFlow()`, `createPaymentSheet()`, `handleURLCallback()`, `initialize()`, `isApplePayAvailable()`, `isGooglePayAvailable()`, `presentApplePay()`, `presentGooglePay()`, `presentPaymentFlow()`, `presentPaymentSheet()`, `updateApplePaySheet()`
- **Events**: none
- **Plugin config keys** (`StripePay`): none in `definitions.ts`

- **Versions reviewed**: `8.0.4` to `8.0.11`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/stripe-pay/
- **Repository**: https://github.com/Cap-go/capacitor-stripe-pay

## Stripe Terminal

- **Package**: `@capgo/capacitor-stripe-terminal`
- **Purpose**: Capacitor plugin for Stripe Terminal in-person payments.
- **Install**:

```bash
npm install @capgo/capacitor-stripe-terminal
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `cancelCollectPaymentMethod()`, `cancelDiscoverReaders()`, `cancelInstallUpdate()`, `cancelReaderReconnection()`, `clearReaderDisplay()`, `collectPaymentMethod()`, `confirmPaymentIntent()`, `connectReader()`, `disconnectReader()`, `discoverReaders()`, `getConnectedReader()`, `initialize()`, `installAvailableUpdate()`, `rebootReader()`, `setConnectionToken()`, `setReaderDisplay()`, `setSimulatorConfiguration()`, `setTapToPayUxConfiguration()`
- **Events**: none
- **Plugin config keys** (`StripeTerminal`): none in `definitions.ts`

- **Versions reviewed**: `8.0.3` to `8.0.9`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/stripe-terminal/
- **Repository**: https://github.com/Cap-go/capacitor-stripe-terminal

## Supabase

- **Package**: `@capgo/capacitor-supabase`
- **Purpose**: Native Supabase SDK integration for Capacitor - Auth, Database, and JWT access
- **Install**:

```bash
npm install @capgo/capacitor-supabase
npx cap sync
```

- **Platforms**: iOS, Android, Web
- **API methods**: `delete()`, `getPluginVersion()`, `getSession()`, `getUser()`, `initialize()`, `insert()`, `refreshSession()`, `select()`, `setSession()`, `signInAnonymously()`, `signInWithOAuth()`, `signInWithOtp()`, `signInWithPassword()`, `signOut()`, `signUp()`, `update()`, `verifyOtp()`
- **Events**: `authStateChange`
- **Plugin config keys** (`Supabase`): none in `definitions.ts`

- **Versions reviewed**: `8.2.1` to `8.2.8`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorSupabase.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorSupabase.podspec
- **Docs**: https://capgo.app/docs/plugins/supabase/
- **Repository**: https://github.com/Cap-go/capacitor-supabase

## Textinteraction

- **Package**: `@capgo/capacitor-textinteraction`
- **Purpose**: Toggle text interaction in Capacitor based iOS apps.
- **Install**:

```bash
npm install @capgo/capacitor-textinteraction
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `getPluginVersion()`, `isEnabled()`, `toggle()`
- **Events**: none
- **Plugin config keys** (`Textinteraction`): none in `definitions.ts`

- **Versions reviewed**: `8.0.35` to `8.1.8`
- **Methods added**: `isEnabled()`
- **Docs**: https://capgo.app/docs/plugins/textinteraction/
- **Repository**: https://github.com/Cap-go/capacitor-textinteraction

## Transitions

- **Package**: `@capgo/capacitor-transitions`
- **Purpose**: Framework-agnostic page transitions for Capacitor apps - iOS-style navigation without opinions
- **Install**:

```bash
npm install @capgo/capacitor-transitions
npx cap sync
```

- **Platforms**: Android
- **API methods**: See `src/definitions.ts` in the repository
- **Events**: none
- **Plugin config keys** (`Transitions`): none in `definitions.ts`

- **Versions reviewed**: `v8.1.9` to `v8.3.9`
- **API delta in window**: none in `definitions.ts` between these tags
- **Docs**: https://capgo.app/docs/plugins/transitions/
- **Repository**: https://github.com/Cap-go/capacitor-transitions

## Twilio Voice

- **Package**: `@capgo/capacitor-twilio-voice`
- **Purpose**: Integrates the Twilio Voice SDK into Capacitor
- **Install**:

```bash
npm install @capgo/capacitor-twilio-voice
npx cap sync
```

- **Platforms**: iOS, Android
- **API methods**: `acceptCall()`, `checkMicrophonePermission()`, `endCall()`, `getCallStatus()`, `getPluginVersion()`, `isLoggedIn()`, `login()`, `logout()`, `makeCall()`, `muteCall()`, `rejectCall()`, `requestMicrophonePermission()`, `setSpeaker()`
- **Events**: `callConnected`, `callDisconnected`, `callInviteCancelled`, `callInviteReceived`, `callQualityWarningsChanged`, `callReconnected`, `callReconnecting`, `callRinging`, `outgoingCallFailed`, `outgoingCallInitiated`, `registrationFailure`, `registrationSuccess`
- **Plugin config keys** (`TwilioVoice`): none in `definitions.ts`

- **Versions reviewed**: `8.2.12` to `8.2.30`
- **Platform or packaging**: package files: android/src/main/,android/build.gradle,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorTwilioVoice.podspec -> android/src/main/,android/build.gradle,android/consumer-rules.pro,dist/,ios/Sources,ios/Tests,Package.swift,CapgoCapacitorTwilioVoice.podspec
- **Docs**: https://capgo.app/docs/plugins/twilio-voice/
- **Repository**: https://github.com/Cap-go/capacitor-twilio-voice
