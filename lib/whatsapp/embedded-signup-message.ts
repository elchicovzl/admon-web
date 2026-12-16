/**
 * Session-logging messages Meta's Embedded Signup popup posts to the opener window.
 * Pure, so the origin check is testable: only https pages on facebook.com (or a subdomain)
 * are trusted; anything else, including look-alike hosts, is ignored.
 */

export type EmbeddedSignupMessage =
  | { kind: "finish"; wabaId: string; phoneNumberId?: string; businessId?: string }
  | { kind: "cancel"; step: string | null }
  | { kind: "error"; message: string }

const FINISH_EVENTS = new Set(["FINISH", "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", "FINISH_ONLY_WABA"])
const META_ID = /^\d{1,30}$/

function trustedOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    return url.protocol === "https:" && (url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com"))
  } catch {
    return false
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function metaId(value: unknown): string | undefined {
  return typeof value === "string" && META_ID.test(value) ? value : undefined
}

export function parseEmbeddedSignupMessage(origin: string, raw: unknown): EmbeddedSignupMessage | null {
  if (!trustedOrigin(origin)) return null

  let message: Record<string, unknown> | null
  try {
    message = asRecord(typeof raw === "string" ? JSON.parse(raw) : raw)
  } catch {
    return null
  }
  if (message?.type !== "WA_EMBEDDED_SIGNUP") return null

  const data = asRecord(message.data) ?? {}
  const event = typeof message.event === "string" ? message.event : ""

  if (FINISH_EVENTS.has(event)) {
    const wabaId = metaId(data.waba_id)
    if (!wabaId) return null
    return { kind: "finish", wabaId, phoneNumberId: metaId(data.phone_number_id), businessId: metaId(data.business_id) }
  }
  if (event === "CANCEL") {
    return { kind: "cancel", step: typeof data.current_step === "string" ? data.current_step : null }
  }
  if (event === "ERROR") {
    return { kind: "error", message: typeof data.error_message === "string" ? data.error_message : "Error en el registro de Meta" }
  }
  return null
}
