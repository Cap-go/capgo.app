const transferCooldownMs = 32 * 24 * 60 * 60 * 1000

export function appTransferAvailableAt(history: unknown): Date | null {
  if (!Array.isArray(history))
    return null
  let latest = 0
  for (const entry of history) {
    if (typeof entry?.transferred_at === 'string') {
      const timestamp = Date.parse(entry.transferred_at)
      if (timestamp > latest)
        latest = timestamp
    }
  }
  return latest ? new Date(latest + transferCooldownMs) : null
}
