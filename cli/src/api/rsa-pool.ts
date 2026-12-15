import type { KeyObject } from 'node:crypto'
import type { PrivateKeyInput } from './crypto'
import { Worker } from 'node:worker_threads'
import { defaultCpuConcurrency } from '../shared/worker-pool'
import { encryptChecksum, encryptChecksumV3, encryptChecksumV4, toPrivateKeyObject } from './crypto'

/** Minimum entry count before spawning worker_threads for parallel RSA signing. */
export const RSA_WORKER_SIGN_THRESHOLD = 64

/** Upper bound on concurrent RSA signing worker threads. */
export const RSA_MAX_WORKERS = 8

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i

export interface RsaParallelOptions {
  /** Override the minimum batch size required to spawn worker threads (default: 64). */
  threshold?: number
  /** Override the maximum worker thread count (default: min(availableParallelism, 8)). */
  maxWorkers?: number
}

export interface ChecksumV4Input {
  plainSha256Hex: string
  ciphertextSha256Hex: string
}

export interface RsaV4Signer {
  sign: (plainSha256Hex: string, ciphertextSha256Hex: string) => Promise<string>
  close: () => Promise<void>
}

/**
 * Inline worker script executed via `new Worker(source, { eval: true })`.
 * Uses dynamic `import()` inside an async IIFE so it runs cleanly under both
 * CommonJS and ES Module evaluation modes across Node 20+, Bun, and single-file
 * bundled CLI builds without external worker-file path resolution.
 */
const RSA_SIGN_WORKER_SOURCE = `
(async () => {
  const { parentPort, workerData } = await import('node:worker_threads');
  const { createPrivateKey, privateEncrypt, constants } = await import('node:crypto');
  const { Buffer } = await import('node:buffer');
  if (!parentPort)
    return;
  try {
    const key = createPrivateKey(workerData.keyPem);
    const padding = constants.RSA_PKCS1_PADDING;
    const signOne = (mode, item) => {
      if (mode === 'v2') {
        return privateEncrypt({ key, padding }, Buffer.from(item, 'base64')).toString('base64');
      }
      if (mode === 'v3') {
        return privateEncrypt({ key, padding }, Buffer.from(item, 'hex')).toString('hex');
      }
      const payload = Buffer.concat([
        Buffer.from(item.plainSha256Hex, 'hex'),
        Buffer.from(item.ciphertextSha256Hex, 'hex'),
      ]);
      return privateEncrypt({ key, padding }, payload).toString('hex');
    };

    if (workerData.kind === 'batch') {
      const mode = workerData.mode;
      const items = workerData.items;
      const results = new Array(items.length);
      for (let i = 0; i < items.length; i++) {
        results[i] = signOne(mode, items[i]);
      }
      parentPort.postMessage({ ok: true, results });
      return;
    }

    parentPort.on('message', (msg) => {
      if (!msg || typeof msg !== 'object')
        return;
      if (msg.type === 'close') {
        parentPort.close();
        return;
      }
      try {
        const signature = signOne(msg.mode, msg.item);
        parentPort.postMessage({ type: 'result', id: msg.id, signature });
      }
      catch (err) {
        parentPort.postMessage({
          type: 'error',
          id: msg.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
    parentPort.postMessage({ type: 'ready' });
  }
  catch (err) {
    parentPort.postMessage({
      ok: false,
      type: 'fatal',
      error: err instanceof Error ? err.message : String(err),
    });
  }
})();
`

function toPrivateKeyPem(key: PrivateKeyInput, keyObj: KeyObject): string {
  if (typeof key === 'string')
    return key
  return keyObj.export({ type: 'pkcs8', format: 'pem' }) as string
}

function validateSha256Hex(digest: string, label: string): void {
  if (!SHA256_HEX_PATTERN.test(digest))
    throw new Error(`${label} must be a SHA-256 hex digest`)
}

function resolveWorkerCount(itemCount: number, options?: RsaParallelOptions): number {
  const threshold = options?.threshold ?? RSA_WORKER_SIGN_THRESHOLD
  if (itemCount < threshold)
    return 1
  const maxWorkers = Math.max(1, options?.maxWorkers ?? RSA_MAX_WORKERS)
  return Math.min(defaultCpuConcurrency(maxWorkers), itemCount)
}

function disposeWorker(worker: Worker): void {
  worker.removeAllListeners()
  // Late errors from a worker tearing down must not become uncaught exceptions.
  worker.on('error', () => {})
  try {
    worker.unref()
  }
  catch {
    // Worker may already be terminated.
  }
  try {
    // Bun's Worker.terminate() promise can hang on eval workers even after
    // native teardown begins; unref + fire-and-forget terminates cleanly in
    // both Node.js and Bun.
    void Promise.resolve(worker.terminate()).catch(() => undefined)
  }
  catch {
    // Ignore teardown errors on already-exited workers.
  }
}

async function runBatchWorkers<TItem>(
  mode: 'v2' | 'v3' | 'v4',
  items: readonly TItem[],
  keyPem: string,
  workerCount: number,
): Promise<string[]> {
  const results: string[] = Array.from({ length: items.length })
  const chunkSize = Math.ceil(items.length / workerCount)
  const workers: Worker[] = []

  try {
    const tasks: Promise<void>[] = []
    for (let start = 0; start < items.length; start += chunkSize) {
      const end = Math.min(start + chunkSize, items.length)
      const slice = items.slice(start, end)
      const sliceStart = start

      tasks.push(new Promise<void>((resolve, reject) => {
        let settled = false
        let worker: Worker
        try {
          worker = new Worker(RSA_SIGN_WORKER_SOURCE, {
            eval: true,
            workerData: { kind: 'batch', mode, keyPem, items: slice },
          })
        }
        catch (err) {
          reject(err)
          return
        }
        workers.push(worker)

        const finish = (err?: Error) => {
          if (settled)
            return
          settled = true
          if (err)
            reject(err)
          else
            resolve()
        }

        worker.once('message', (msg: { ok?: boolean, results?: string[], error?: string }) => {
          if (msg && msg.ok && Array.isArray(msg.results) && msg.results.length === slice.length) {
            for (let i = 0; i < msg.results.length; i++) {
              results[sliceStart + i] = msg.results[i]!
            }
            finish()
          }
          else {
            finish(new Error(msg?.error ?? 'RSA signing worker returned an invalid response'))
          }
        })
        worker.once('error', err => finish(err instanceof Error ? err : new Error(String(err))))
        worker.once('exit', (code) => {
          if (!settled)
            finish(new Error(`RSA signing worker exited prematurely with code ${code}`))
        })
      }))
    }

    await Promise.all(tasks)
    return results
  }
  finally {
    for (const worker of workers) {
      disposeWorker(worker)
    }
  }
}

/**
 * Sign a batch of V2 or V3 checksums using a pre-parsed KeyObject and, for
 * batches at or above `RSA_WORKER_SIGN_THRESHOLD`, a bounded worker_threads pool.
 * Gracefully falls back to in-process KeyObject signing if workers fail to start.
 */
export async function signChecksumsBatch(
  mode: 'v2' | 'v3',
  checksums: readonly string[],
  key: PrivateKeyInput,
  options?: RsaParallelOptions,
): Promise<string[]> {
  // Always parse and validate the private key once up front.
  const keyObj = toPrivateKeyObject(key)
  if (checksums.length === 0)
    return []

  const signSync = () =>
    checksums.map(checksum =>
      mode === 'v3' ? encryptChecksumV3(checksum, keyObj) : encryptChecksum(checksum, keyObj),
    )

  const workerCount = resolveWorkerCount(checksums.length, options)
  if (workerCount <= 1)
    return signSync()

  try {
    return await runBatchWorkers(mode, checksums, toPrivateKeyPem(key, keyObj), workerCount)
  }
  catch {
    return signSync()
  }
}

/**
 * Sign a batch of V4 (plaintext + ciphertext SHA-256) checksum pairs using a
 * pre-parsed KeyObject and a bounded worker_threads pool for large batches.
 */
export async function signChecksumsV4Batch(
  pairs: ReadonlyArray<ChecksumV4Input>,
  key: PrivateKeyInput,
  options?: RsaParallelOptions,
): Promise<string[]> {
  const keyObj = toPrivateKeyObject(key)
  for (const pair of pairs) {
    validateSha256Hex(pair.plainSha256Hex, 'Plaintext checksum')
    validateSha256Hex(pair.ciphertextSha256Hex, 'Ciphertext checksum')
  }
  if (pairs.length === 0)
    return []

  const signSync = () =>
    pairs.map(pair => encryptChecksumV4(pair.plainSha256Hex, pair.ciphertextSha256Hex, keyObj))

  const workerCount = resolveWorkerCount(pairs.length, options)
  if (workerCount <= 1)
    return signSync()

  try {
    return await runBatchWorkers('v4', pairs, toPrivateKeyPem(key, keyObj), workerCount)
  }
  catch {
    return signSync()
  }
}

interface PendingV4Job {
  id: number
  plainSha256Hex: string
  ciphertextSha256Hex: string
  resolve: (signature: string) => void
  reject: (error: Error) => void
}

interface PoolWorkerSlot {
  worker: Worker
  ready: boolean
  busy: boolean
  dead: boolean
  currentJob: PendingV4Job | null
}

/**
 * Create a streaming V4 RSA signer for `prepareManifestUploadEntries`.
 * - For small manifests (< threshold), reuses a single pre-parsed `KeyObject` in-process.
 * - For large manifests (>= threshold), runs a bounded pool of persistent worker_threads
 *   that each parse the `KeyObject` once, overlapping RSA signing with file I/O and Brotli.
 * - Always call `close()` in a `finally` block to terminate workers cleanly.
 */
export function createRsaV4Signer(
  key: PrivateKeyInput,
  totalEntries: number,
  options?: RsaParallelOptions,
): RsaV4Signer {
  const keyObj = toPrivateKeyObject(key)
  const workerCount = resolveWorkerCount(totalEntries, options)

  if (workerCount <= 1) {
    return {
      sign: async (plainSha256Hex, ciphertextSha256Hex) =>
        encryptChecksumV4(plainSha256Hex, ciphertextSha256Hex, keyObj),
      close: async () => {},
    }
  }

  const keyPem = toPrivateKeyPem(key, keyObj)
  const slots: PoolWorkerSlot[] = []
  const queue: PendingV4Job[] = []
  let nextJobId = 1
  let closed = false
  let fallbackOnly = false

  const resolveInProcess = (job: PendingV4Job) => {
    try {
      job.resolve(encryptChecksumV4(job.plainSha256Hex, job.ciphertextSha256Hex, keyObj))
    }
    catch (err) {
      job.reject(err instanceof Error ? err : new Error(String(err)))
    }
  }

  const drainQueueInProcess = () => {
    while (queue.length > 0) {
      const job = queue.shift()!
      resolveInProcess(job)
    }
  }

  const dispatch = () => {
    if (closed)
      return
    if (fallbackOnly) {
      drainQueueInProcess()
      return
    }
    for (const slot of slots) {
      if (queue.length === 0)
        break
      if (!slot.dead && slot.ready && !slot.busy) {
        const job = queue.shift()!
        slot.busy = true
        slot.currentJob = job
        try {
          slot.worker.postMessage({
            id: job.id,
            mode: 'v4',
            item: {
              plainSha256Hex: job.plainSha256Hex,
              ciphertextSha256Hex: job.ciphertextSha256Hex,
            },
          })
        }
        catch {
          slot.dead = true
          slot.busy = false
          slot.currentJob = null
          resolveInProcess(job)
          if (slots.every(s => s.dead)) {
            fallbackOnly = true
            drainQueueInProcess()
          }
        }
      }
    }
  }

  const markSlotDead = (slot: PoolWorkerSlot) => {
    if (slot.dead)
      return
    slot.dead = true
    slot.ready = false
    slot.busy = false
    const activeJob = slot.currentJob
    slot.currentJob = null
    if (activeJob && !closed) {
      resolveInProcess(activeJob)
    }
    if (!closed && slots.every(s => s.dead)) {
      fallbackOnly = true
      drainQueueInProcess()
    }
  }

  for (let i = 0; i < workerCount; i++) {
    try {
      const worker = new Worker(RSA_SIGN_WORKER_SOURCE, {
        eval: true,
        workerData: { kind: 'pool', keyPem },
      })
      const slot: PoolWorkerSlot = {
        worker,
        ready: false,
        busy: false,
        dead: false,
        currentJob: null,
      }
      slots.push(slot)

      worker.on('message', (msg: { type?: string, id?: number, signature?: string, error?: string }) => {
        if (!msg || typeof msg !== 'object')
          return
        if (msg.type === 'ready') {
          slot.ready = true
          dispatch()
          return
        }
        if (msg.type === 'fatal') {
          markSlotDead(slot)
          return
        }
        const job = slot.currentJob
        if (!job || msg.id !== job.id)
          return
        slot.currentJob = null
        slot.busy = false
        if (msg.type === 'result' && typeof msg.signature === 'string') {
          job.resolve(msg.signature)
        }
        else {
          job.reject(new Error(msg.error ?? 'RSA signing worker failed'))
        }
        dispatch()
      })
      worker.on('error', () => markSlotDead(slot))
      worker.on('exit', () => markSlotDead(slot))
    }
    catch {
      // If any worker fails to construct, continue with remaining workers or fallback.
    }
  }

  if (slots.length === 0)
    fallbackOnly = true

  return {
    sign: (plainSha256Hex, ciphertextSha256Hex) => {
      try {
        validateSha256Hex(plainSha256Hex, 'Plaintext checksum')
        validateSha256Hex(ciphertextSha256Hex, 'Ciphertext checksum')
      }
      catch (err) {
        return Promise.reject(err)
      }
      if (closed)
        return Promise.reject(new Error('RSA signer pool is closed'))
      if (fallbackOnly) {
        try {
          return Promise.resolve(encryptChecksumV4(plainSha256Hex, ciphertextSha256Hex, keyObj))
        }
        catch (err) {
          return Promise.reject(err)
        }
      }
      return new Promise<string>((resolve, reject) => {
        queue.push({
          id: nextJobId++,
          plainSha256Hex,
          ciphertextSha256Hex,
          resolve,
          reject,
        })
        dispatch()
      })
    },
    close: async () => {
      if (closed)
        return
      closed = true
      while (queue.length > 0) {
        const job = queue.shift()!
        job.reject(new Error('RSA signer pool closed before signing completed'))
      }
      for (const slot of slots) {
        slot.dead = true
        if (slot.currentJob) {
          const job = slot.currentJob
          slot.currentJob = null
          job.reject(new Error('RSA signer pool closed before signing completed'))
        }
        try {
          slot.worker.postMessage({ type: 'close' })
        }
        catch {
          // Worker may already be closed.
        }
        disposeWorker(slot.worker)
      }
    },
  }
}
