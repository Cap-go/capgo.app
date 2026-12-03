/**
 * The network an IP belongs to: its /24 for IPv4, its /48 for IPv6. Shared by
 * the worker (appleTestNetworks lookup) and the script that generates the list.
 * Returns null for anything that is not a plain IP address.
 */
export function networkKey(ip: string): string | null {
  const value = ip.trim().toLowerCase()
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) {
    const octets = value.split('.').map(Number)
    if (octets.some(octet => octet > 255))
      return null
    return octets.slice(0, 3).join('.')
  }
  if (!value.includes(':') || !/^[\da-f:.]+$/.test(value))
    return null
  const halves = value.split('::')
  if (halves.length > 2)
    return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  // An embedded IPv4 tail (::ffff:1.2.3.4) takes two groups; only the first three matter.
  const groupCount = head.length + tail.length + (tail.at(-1)?.includes('.') ? 1 : 0)
  if (halves.length === 1 ? groupCount !== 8 : groupCount > 7)
    return null
  const groups = [...head, ...Array.from({ length: 8 - groupCount }, () => '0'), ...tail]
  const prefix = groups.slice(0, 3)
  if (prefix.some(group => !/^[\da-f]{1,4}$/.test(group)))
    return null
  return prefix.map(group => Number.parseInt(group, 16).toString(16)).join(':')
}
