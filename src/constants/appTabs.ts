import type { Tab } from '~/components/comp_def'
import IconObserve from '~/icons/eye.svg?component'
import IconBell from '~/icons/notifications.svg?component'
import IconCube from '~/icons/package.svg?component'
import IconCog from '~/icons/settings.svg?component'
import IconChannel from '~/icons/signal.svg?component'
import IconDevice from '~/icons/smartphone.svg?component'
import IconBuild from '~/icons/wrench.svg?component'

// Tabs follow the release workflow and the product groups used on capgo.app:
// observe first (the app overview is its landing sub-tab), then ship
// (bundles, channels, native builds), then monitor & reach users (devices,
// push), then configure.
export const appTabs: Tab[] = [
  { label: 'observe', icon: IconObserve, key: '', group: 'overview', description: 'observe-description' },
  { label: 'bundles', icon: IconCube, key: '/bundles', group: 'ship', description: 'bundles-description' },
  { label: 'channels', icon: IconChannel, key: '/channels', group: 'ship', description: 'channels-description' },
  { label: 'builds', icon: IconBuild, key: '/builds', group: 'ship', description: 'builds-description' },
  { label: 'devices', icon: IconDevice, key: '/devices', group: 'monitor', description: 'devices-description' },
  { label: 'notifications', icon: IconBell, key: '/notifications', badge: 'beta', group: 'monitor', description: 'notifications-description' },
  { label: 'settings', icon: IconCog, key: '/settings', group: 'configure', description: 'app-settings-description' },
]
