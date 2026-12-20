import type { UserModule } from '~/types'
import { Capacitor } from '@capacitor/core'
import { Keyboard } from '@capacitor/keyboard'
import { trackKeyboardInset } from '~/services/keyboardInset'

// Keeps modals and focused fields above the on-screen keyboard in the native app.
export const install: UserModule = () => {
  if (!Capacitor.isNativePlatform())
    return
  trackKeyboardInset({
    onShow: (listener) => {
      void Keyboard.addListener('keyboardWillShow', info => listener(info.keyboardHeight))
      // The final height can differ from the announced one (suggestion bar, emoji keyboard).
      void Keyboard.addListener('keyboardDidShow', info => listener(info.keyboardHeight))
    },
    onHide: (listener) => {
      void Keyboard.addListener('keyboardWillHide', listener)
    },
  })
}
