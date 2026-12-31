export async function formatDeviceJson(body: Blob) {
  const { data, rowCount, limit } = await new Response(body).json() as {
    data?: unknown[]
    rowCount?: number
    limit?: number
  }
  const blob = new Blob([JSON.stringify(data ?? [], null, 2), '\n'], { type: 'application/json' })
  return { blob, rowCount, limit }
}
