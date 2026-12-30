/**
 * First-contact notice (AI-5, S-AI-2): the client is told they are talking to a virtual assistant
 * and that continuing means accepting the privacy policy, linked in one short line at the end. It
 * does not advertise the «asesor» keyword, which still works. Every message the assistant sends
 * before the notice was delivered carries it, holding and handoff texts included; the turn
 * (PR3.6b) records `consentNoticeSentAt` only once a carrier message reaches SENT. The published
 * policy (app/privacy) describes this message: keep both in step. Pure.
 */

const DEFAULT_SITE_URL = "https://administracionsegura.co"

/** `NEXT_PUBLIC_SITE_URL` without a trailing slash, with the same default as lib/seo.ts. */
export function siteUrlFrom(env: Partial<Record<string, string | undefined>> = process.env): string {
  return (env.NEXT_PUBLIC_SITE_URL?.trim() || DEFAULT_SITE_URL).replace(/\/+$/, "")
}

export const ASSISTANT_INTRO = "Hola, le escribe el asistente virtual de Administración Segura."

export function privacyNotice(siteUrl: string): string {
  return `Al continuar, acepta nuestra política de datos: ${siteUrl}/privacy`
}

/** The introduction, the reply and the privacy line; only the reply once the notice was sent. */
export function prefixConsent(text: string, consentNoticeSentAt: Date | null, siteUrl: string): string {
  return consentNoticeSentAt ? text : `${ASSISTANT_INTRO} ${text}\n\n${privacyNotice(siteUrl)}`
}
