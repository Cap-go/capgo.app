export function responseEventData(block: string) {
  return block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')
}

const MAX_PREVIEW_CHARS = 4096
// Both created and completed can echo the full tool catalog. Match the proxy's 1 MiB
// request budget in decoded code units while bounding unterminated SSE events.
const MAX_EVENT_CHARS = 1024 * 1024

interface PreviewEvent {
  type?: string
  item?: { id?: string, type?: string, role?: string, phase?: string, recipient?: string, channel?: string }
  response?: { output?: Array<{ type?: string }> }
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
  let completed = false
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
    pending = ''
    completed = false
    clear()
  }

  function beginMessage(event: PreviewEvent) {
    clear()
    const item = event.item
    if (item?.type === 'message' && item.role === 'assistant' && (item.phase == null || item.phase === 'final_answer')
      && (item.recipient == null || item.recipient === 'all') && (item.channel == null || item.channel === 'final')
      && typeof item.id === 'string' && item.id && typeof event.output_index === 'number' && Number.isInteger(event.output_index)) {
      message = { id: item.id, index: event.output_index }
    }
  }

  function appendDelta(event: PreviewEvent) {
    if (!message || event.item_id !== message.id || event.output_index !== message.index || typeof event.delta !== 'string' || preview.length >= MAX_PREVIEW_CHARS)
      return
    preview += event.delta.slice(0, MAX_PREVIEW_CHARS - preview.length)
    timer ??= setTimeout(() => {
      timer = undefined
      // The cap or a JSON delta boundary can split a surrogate pair.
      const last = preview.codePointAt(preview.length - 1) ?? 0
      publish(last >= 0xD800 && last <= 0xDBFF ? preview.slice(0, -1) : preview)
    }, 100)
  }

  function consume(block: string) {
    if (block.length > MAX_EVENT_CHARS)
      return stop()
    const data = responseEventData(block)
    if (!data || (completed && data === '[DONE]'))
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
    handleEvent(event)
  }

  function handleEvent(event: PreviewEvent) {
    const type = event?.type
    if (!type || type === 'response.failed' || type === 'response.incomplete' || type === 'error')
      return stop()
    // A tool round never produces the final reply, even if a later completed event
    // omits the call and the agent falls back to the streamed items.
    if (event.item?.type === 'function_call' || type === 'response.function_call_arguments.delta' || type === 'response.function_call_arguments.done')
      return stop()
    if (completed)
      return
    if (type === 'response.completed') {
      const output = event.response?.output
      if (!Array.isArray(output) || output.some(item => item?.type === 'function_call'))
        return stop()
      // Keep the bubble until Vue swaps it for the parsed answer. EOF can arrive many
      // frames later, and removing it now would clamp a reader's scroll position.
      completed = true
      clearTimeout(timer)
      return
    }
    if (type === 'response.output_item.added') {
      beginMessage(event)
    }
    else if (type === 'response.output_item.done' && event.item?.type === 'message') {
      message = undefined
    }
    else if (type === 'response.output_text.delta') {
      appendDelta(event)
    }
    else if (type === 'response.output_item.done') {
      clear()
    }
  }

  function feed(chunk: string) {
    if (stopped)
      return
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
    if (pending.length > MAX_EVENT_CHARS)
      stop()
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        return text + decoder.decode()
      const chunk = decoder.decode(value, { stream: true })
      text += chunk
      feed(chunk)
    }
  }
  catch (error) {
    completed = false
    throw error
  }
  finally {
    reader.releaseLock()
    if (!completed)
      clear()
  }
}
