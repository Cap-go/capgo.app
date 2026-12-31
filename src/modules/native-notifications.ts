import type { UserModule } from '~/types'
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { isSpoofed, useConsole } from '~/services/console'

export const install: UserModule = () => {
  if (!Capacitor.isNativePlatform())
    return
  // The notifications plugin is native-only; keep it out of the web entry chunk.
  const notifications = import('~/services/nativeNotifications')
  notifications
    .then(({ setupNativeNotifications }) => setupNativeNotifications())
    .catch(error => console.error('Cannot set up native notifications', error))

  // Object identity also invalidates pending checks across sign-out and same-user sign-in.
  let user: { id: string } | null = null
  const registerWhenActive = async () => {
    const candidate = user
    if (!candidate)
      return
    try {
      const { hasNativeNotificationRegistration, registerNativeNotifications } = await notifications
      if (candidate !== user || hasNativeNotificationRegistration(candidate.id) || isSpoofed())
        return
      // A silent push can launch the app in the background. Only cross the bridge
      // when registration is needed, then recheck the identity before prompting.
      const { isActive } = await App.getState().catch(() => ({ isActive: false }))
      if (isActive && candidate === user && !isSpoofed())
        await registerNativeNotifications(candidate.id)
    }
    catch (error) {
      console.error('Cannot register native notifications', error)
    }
  }

  void App.addListener('appStateChange', ({ isActive }) => {
    if (isActive)
      void registerWhenActive()
  })

  useConsole().auth.onAuthStateChange((event, session) => {
    // Never bind an admin's device to the customer they are logged in as.
    // Defer: calling the auth client from inside its own callback must not re-enter it,
    // and the spoof marker is written only after setSession resolves.
    setTimeout(() => {
      const previousUserId = user?.id
      const nextUserId = event !== 'SIGNED_OUT' && !isSpoofed() ? session?.user?.id : undefined
      if (previousUserId !== nextUserId)
        user = nextUserId ? { id: nextUserId } : null
      if (event === 'SIGNED_OUT' || (previousUserId && previousUserId !== user?.id)) {
        notifications
          .then(({ unregisterNativeNotifications }) => unregisterNativeNotifications(event === 'SIGNED_OUT'))
          .then(() => registerWhenActive())
          .catch(error => console.error('Cannot refresh native notification registration', error))
      }
      else {
        void registerWhenActive()
      }
    }, 0)
  })
}
