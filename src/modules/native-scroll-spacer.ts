import type { UserModule } from '~/types'
import { Capacitor } from '@capacitor/core'
import { trackNativeScrollSpacers } from '~/services/nativeScrollSpacer'

// Lets the last rows of every native page scroll clear of the native tabbar.
export const install: UserModule = () => {
  if (!Capacitor.isNativePlatform())
    return
  trackNativeScrollSpacers()
}
