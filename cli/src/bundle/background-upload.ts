import type { UploadReporter } from './reporter'
import { AsyncLocalStorage } from 'node:async_hooks'
import { setMaxListeners } from 'node:events'
import { getUploadReporter, runWithUploadReporter } from './reporter'

const cancelSignalStorage = new AsyncLocalStorage<AbortSignal>()

/** Aborts when the background upload the caller runs in is cancelled; undefined outside of one. */
export function getUploadCancelSignal(): AbortSignal | undefined {
  return cancelSignalStorage.getStore()
}

export interface BackgroundUpload<T> {
  /** Resolves when nothing is running anymore, whatever the outcome. */
  settled: () => Promise<void>
  /** Stops every request, waits until nothing is running, and never shows its output. */
  cancel: () => Promise<void>
  /** Shows the output held so far, then prints live, and returns the outcome. */
  join: () => Promise<T>
}

/** Holds everything printed until `release()`, so two uploads never draw on the same line. */
function holdOutput(target: UploadReporter): { reporter: UploadReporter, release: () => void } {
  let held: Array<{ progressOf?: object, print: () => void }> | undefined = []
  const say = (print: () => void, progressOf?: object) => {
    if (!held) {
      print()
      return
    }
    // Only the latest progress of a spinner matters: thousands of files must not pile up here.
    if (progressOf && held.at(-1)?.progressOf === progressOf)
      held.pop()
    held.push({ progressOf, print })
  }
  return {
    reporter: {
      info: message => say(() => target.info(message)),
      warn: message => say(() => target.warn(message)),
      error: message => say(() => target.error(message)),
      success: message => say(() => target.success(message)),
      intro: message => say(() => target.intro(message)),
      outro: message => say(() => target.outro(message)),
      spinner: () => {
        const spinner = target.spinner()
        return {
          start: message => say(() => spinner.start(message)),
          message: message => say(() => spinner.message(message), spinner),
          stop: message => say(() => spinner.stop(message)),
          error: message => say(() => spinner.error(message)),
        }
      },
    },
    release() {
      const lines = held ?? []
      held = undefined
      for (const line of lines)
        line.print()
    },
  }
}

/** Starts `upload` now, silently. The caller must end it with `join()` or `cancel()`. */
export function startBackgroundUpload<T>(upload: () => Promise<T>): BackgroundUpload<T> {
  const output = holdOutput(getUploadReporter())
  const controller = new AbortController()
  // Every existence check listens to this signal: no leak warning for large bundles.
  setMaxListeners(0, controller.signal)
  const outcome = cancelSignalStorage.run(controller.signal, () => runWithUploadReporter(output.reporter, upload))
  // Handled here, so a failure before `join()` is never an unhandled rejection.
  const settled = outcome.then(() => {}, () => {})
  return {
    settled: () => settled,
    cancel() {
      controller.abort()
      return settled
    },
    join() {
      output.release()
      return outcome
    },
  }
}
