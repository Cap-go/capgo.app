import { formatDeviceJson } from './deviceExport'

export default async function handleExport({ data }: MessageEvent<Blob>) {
  try {
    globalThis.postMessage(await formatDeviceJson(data))
  }
  catch {
    globalThis.postMessage(null)
  }
}

globalThis.onmessage = handleExport
