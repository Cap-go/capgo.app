export function responseEventData(block: string) {
  return block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')
}

const MAX_PREVIEW_CHARS = 4096

interface PreviewEvent {
  type?: string
  item?: { id?: string, type?: string, role?: string, phase?: string, recipient?: string, channel?: string }
  item_id?: string
  output_index?: number
  delta?: string
}

// Keep a bounded, disposable prefix separate from the authoritative transcript. A stream
// without an explicit assistant message (or with an unfamiliar phase) stays buffered.
export async function readAssistantPreview(body: ReadableStream<Uint8Array>, publish: (text: string) => void): Promise<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let pending = ''
  let stopped = false
  let message: { id: string, index: number } | undefined
  let preview = ''
  let timer: ReturnType<typeof setTimeout> | undefined

  function clear() {
    clearTimeout(timer)
    timer = undefined
    message = undefined
    if (preview)
      publish('')
    preview = ''
  }

  function stop() {
    stopped = true
    clear()
  }

  function consume(block: string) {
    const data = responseEventData(block)
    if (!data)
      return
    if (data === '[DONE]')
      return stop()
    let event: PreviewEvent
    try {
      event = JSON.parse(data)
    }
    catch {
      return stop()
    }
    const type = event?.type
    if (!type || type === 'response.completed' || type === 'response.failed' || type === 'response.incomplete' || type === 'error')
      return stop()
    if (type === 'response.output_item.added') {
      clear()
      const item = event.item
      if (item?.type === 'message' && item.role === 'assistant' && (item.phase == null || item.phase === 'final_answer')
        && (item.recipient == null || item.recipient === 'all') && (item.channel == null || item.channel === 'final')
        && typeof item.id === 'string' && item.id && typeof event.output_index === 'number' && Number.isInteger(event.output_index)) {
        message = { id: item.id, index: event.output_index }
      }
    }
    else if (type === 'response.output_item.done' && event.item?.type === 'message') {
      message = undefined
    }
    else if (type === 'response.output_text.delta') {
      if (!message || event.item_id !== message.id || event.output_index !== message.index || typeof event.delta !== 'string' || preview.length >= MAX_PREVIEW_CHARS)
        return
      preview += event.delta.slice(0, MAX_PREVIEW_CHARS - preview.length)
      timer ??= setTimeout(() => {
        timer = undefined
        // The cap or a JSON delta boundary can split a surrogate pair.
        const last = preview.charCodeAt(preview.length - 1)
        publish(last >= 0xD800 && last <= 0xDBFF ? preview.slice(0, -1) : preview)
      }, 100)
    }
    else if (type === 'response.output_item.done' || type === 'response.function_call_arguments.delta' || type === 'response.function_call_arguments.done') {
      clear()
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        return text + decoder.decode()
      const chunk = decoder.decode(value, { stream: true })
      text += chunk
      if (stopped)
        continue
      pending += chunk
      if (chunk.includes('\n')) {
        const blocks = pending.split(/\r?\n\r?\n/)
        pending = blocks.pop()!
        for (const block of blocks) {
          consume(block)
          if (stopped)
            break
        }
      }
      // A broken stream without event boundaries must not grow the preview parser forever.
      if (pending.length > 64 * 1024)
        stop()
    }
  }
  finally {
    reader.releaseLock()
    clear()
  }
}
