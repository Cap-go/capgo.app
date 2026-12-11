import { z } from 'zod'

// ============================================================================
// Docs Feedback Schemas (shared by `docs feedback` and capgo_submit_doc_feedback)
// ============================================================================

export const DOC_FEEDBACK_KINDS = ['question', 'frustration', 'bug', 'suggestion'] as const

export const docFeedbackKindSchema = z.enum(DOC_FEEDBACK_KINDS)

/** Payload sent to POST /private/docs/feedback. Bounds match the backend schema. */
export const docFeedbackPayloadSchema = z.object({
  page: z.string().trim().min(1).max(2048).describe('capgo.app docs page URL or /docs/... path'),
  kind: docFeedbackKindSchema.describe('Feedback category: question, frustration, bug or suggestion'),
  message: z.string().trim().min(1).max(4000).describe('Technical note for the docs team (no secrets or customer data)'),
  context: z.string().trim().max(2000).optional().describe('What you were implementing or which API was unclear'),
  orgId: z.string().uuid().optional().describe('Organization id when org-specific. Requires an API key with read access to that organization, otherwise it is ignored (anonymous) or rejected (403).'),
  cliVersion: z.string().trim().max(64).optional().describe('@capgo/cli version string'),
  sdkVersion: z.string().trim().max(64).optional().describe('Relevant Capacitor or plugin version'),
})

/** CLI and SDK-style helper options: the payload with a defaulted kind, plus auth and output fields. */
export const docFeedbackOptionsSchema = docFeedbackPayloadSchema.extend({
  kind: docFeedbackKindSchema.default('question'),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  json: z.boolean().optional(),
})

export type DocFeedbackOptions = z.input<typeof docFeedbackOptionsSchema>
