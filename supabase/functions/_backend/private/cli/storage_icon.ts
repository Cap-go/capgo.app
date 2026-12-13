import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { parseBody, quickError, simpleError } from '../../utils/hono.ts'
import { uploadImage } from '../../utils/image_storage.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { assertAllowedImagePath } from '../../utils/storage.ts'
import { isValidAppId } from '../../utils/utils.ts'
import { z } from 'zod'
import { safeParseSchema } from '../../utils/schema_validation.ts'

const MAX_ICON_BYTES = 5 * 1024 * 1024
// Raster formats only: never store caller-chosen types such as SVG/HTML in image storage.
const ALLOWED_ICON_CONTENT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const uploadIconBodySchema = z.object({
  app_id: z.string().min(1),
  org_id: z.uuid(),
  content_base64: z.string().min(1),
  content_type: z.string().min(1),
  upsert: z.boolean().optional(),
})

export async function uploadCliAppIcon(
  c: Context<MiddlewareKeyVariables>,
  _apikey: Database['public']['Tables']['apikeys']['Row'],
): Promise<Response> {
  const bodyRaw = await parseBody<unknown>(c)
  const bodyParsed = safeParseSchema(uploadIconBodySchema, bodyRaw)
  if (!bodyParsed.success) {
    throw simpleError('invalid_body', 'Invalid body', { error: bodyParsed.error })
  }

  const body = bodyParsed.data
  if (!isValidAppId(body.app_id)) {
    throw quickError(400, 'invalid_app_id', 'App ID must be a reverse domain string', { app_id: body.app_id })
  }

  const contentType = body.content_type.split(';')[0]?.trim().toLowerCase() ?? ''
  if (!ALLOWED_ICON_CONTENT_TYPES.has(contentType)) {
    throw quickError(400, 'invalid_icon_content_type', 'Icon must be a PNG, JPEG, WebP, or GIF image', {
      allowed: [...ALLOWED_ICON_CONTENT_TYPES],
    })
  }

  const iconPath = `org/${body.org_id}/${body.app_id}/icon`
  const normalizedPath = assertAllowedImagePath(iconPath, { orgId: body.org_id, appId: body.app_id })
  if (!normalizedPath) {
    throw quickError(400, 'invalid_icon_path', 'Icon path must belong to this app organization', {
      app_id: body.app_id,
      org_id: body.org_id,
    })
  }

  let bytes: Uint8Array
  try {
    bytes = Uint8Array.from(atob(body.content_base64), char => char.charCodeAt(0))
  }
  catch {
    throw quickError(400, 'invalid_icon_payload', 'Icon payload must be valid base64')
  }

  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ICON_BYTES) {
    throw quickError(400, 'invalid_icon_size', 'Icon payload size is invalid', {
      max_bytes: MAX_ICON_BYTES,
      size_bytes: bytes.byteLength,
    })
  }

  // Resolve existence with the admin client: an app hidden by the caller's RLS must
  // not be treated as missing, otherwise an org.create_app-only key could overwrite it.
  let existingApp: { app_id: string, owner_org: string } | null
  const pg = await getPgClient(c)
  try {
    const { rows } = await pg.query<ReyloRows['uploadCliAppIcon']>(
      'SELECT app_id, owner_org FROM public.apps WHERE app_id = $1',
      [body.app_id],
    )
    existingApp = rows[0] ?? null
  }
  catch (existingAppError) {
    throw simpleError('cannot_upload_icon', 'Cannot resolve app for icon upload', { error: existingAppError })
  }
  finally {
    closeClient(c, pg)
  }

  const allowed = existingApp
    ? existingApp.owner_org === body.org_id && await checkPermission(c, 'app.update_settings', { appId: body.app_id })
    : await checkPermission(c, 'org.create_app', { orgId: body.org_id })

  if (!allowed) {
    throw quickError(403, 'cannot_upload_icon', 'You cannot upload an icon for this app', {
      app_id: body.app_id,
      org_id: body.org_id,
    })
  }

  let result: 'ok' | 'conflict'
  try {
    result = await uploadImage(c, normalizedPath, bytes, { contentType, upsert: body.upsert === true })
  }
  catch (uploadError) {
    throw simpleError('cannot_upload_icon', 'Cannot upload app icon', { error: uploadError })
  }
  if (result === 'conflict')
    return c.json({ path: normalizedPath, conflict: true }, 409)

  return c.json({ path: normalizedPath })
}
