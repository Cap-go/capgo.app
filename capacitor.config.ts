import type { CapacitorConfig } from '@capacitor/cli'
import pkg from './package.json'

// Capgo mobile app: native plugin set for plugin doc QR previews.
const config: CapacitorConfig = {
  appId: 'ee.forgr.capacitor_go',
  appName: 'Capgo',
  webDir: 'dist',
  plugins: {
    CapgoNotifications: {
      presentationOptions: [
        'badge',
        'sound',
        'alert',
      ],
    },
    PushNotifications: {
      presentationOptions: [
        'badge',
        'sound',
        'alert',
      ],
    },
    SplashScreen: {
      launchAutoHide: false,
      androidScaleType: 'CENTER_CROP',
    },
    CapacitorUpdater: {
      shakeMenu: true,
      shakeMenuGesture: 'threeFingerPinch',
      allowPreview: true,
      // Customer preview bundles use their app semver; v9 builtinMinimum (default true) would block versions below native or `version`.
      builtinMinimum: false,
      autoUpdate: 'atInstall',
      autoSplashscreen: true,
      version: pkg.version,
    },
    Env: {
      DEMO_API_URL: 'https://api.example.com',
      DEMO_TENANT_ID: 'capgo-plugin-preview',
    },
    DeviceIntegrity: {
      cloudProjectNumber: '123456789012',
    },
  },
  ios: {
    // Long-pressing a link opens a native link preview: a browser tell in an app shell.
    allowsLinkPreview: false,
  },
  android: {
    webContentsDebuggingEnabled: true,
  },
}

export default config
