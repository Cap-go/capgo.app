export function parseUploadChannels(channel: string | null | undefined): string[] {
  if (!channel)
    return []

  const channels = channel
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)

  return Array.from(new Set(channels))
}

export function formatUploadChannels(channels: readonly string[]): string {
  return channels.join(', ')
}

export function getChannelsToAssignByChecksum(
  channels: readonly string[],
  currentChecksum: string,
  remoteChecksums: ReadonlyMap<string, string | null | undefined>,
  /** Maps a checksum to the value that identifies the bundle content (signed checksums differ per upload). */
  contentKey: (checksum: string) => string = checksum => checksum,
): { channelsAlreadyCurrent: string[], channelsToAssign: string[] } {
  const channelsAlreadyCurrent: string[] = []
  const channelsToAssign: string[] = []
  const currentContent = contentKey(currentChecksum)

  for (const channel of channels) {
    const remoteChecksum = remoteChecksums.get(channel)
    if (remoteChecksum && contentKey(remoteChecksum) === currentContent) {
      channelsAlreadyCurrent.push(channel)
      continue
    }

    channelsToAssign.push(channel)
  }

  return { channelsAlreadyCurrent, channelsToAssign }
}
