import prisma from "@/lib/db/prisma"
import { getWhatsAppConfig } from "@/lib/config/runtime-config"
import { CloudApiError, DEFAULT_GRAPH_VERSION, callGraph } from "./cloud-api"
import { isAiGloballyEnabled } from "./transitions"
import { asRecord } from "./utils"

/**
 * Coexistence onboarding: connects the company's existing WhatsApp Business app number to the
 * Cloud API through Meta Embedded Signup, then requests the one-shot contact and history syncs.
 *
 * Tokens: the business token from the code exchange is used only inside `completeCoexistenceSignup`
 * (subscribe the app, read the number) and is never stored or returned. The syncs use the env
 * system-user token on `WHATSAPP_PHONE_NUMBER_ID`, so WhatsApp must already run on the connected number.
 */

/** Meta accepts each sync once, within 24 h of onboarding. */
export const COEXISTENCE_SYNC_WINDOW_MS = 24 * 60 * 60 * 1000

export type CoexistenceSyncKind = "contacts" | "history"

/** A rule or Meta refusal with a message safe to show the SUPER_ADMIN (Spanish UI copy). */
export class CoexistenceError extends Error {
  readonly name = "CoexistenceError"
}

const GRAPH_HOST = "https://graph.facebook.com"
const SINGLETON = { id: "singleton" } as const

const SYNC = {
  contacts: { syncType: "smb_app_state_sync", at: "contactsSyncRequestedAt", id: "contactsSyncRequestId", label: "contactos" },
  history: { syncType: "history", at: "historySyncRequestedAt", id: "historySyncRequestId", label: "historial" },
} as const

function graphVersion(): string {
  return getWhatsAppConfig().graphVersion ?? DEFAULT_GRAPH_VERSION
}

function metaMessage(error: unknown): string {
  return error instanceof CloudApiError ? error.message : "Error de red al llamar a Meta"
}

/** Code -> business token. The app secret goes only in the query string of this server-side call. */
async function exchangeCode(code: string, appId: string, appSecret: string): Promise<string> {
  const url = new URL(`${GRAPH_HOST}/${graphVersion()}/oauth/access_token`)
  url.searchParams.set("client_id", appId)
  url.searchParams.set("client_secret", appSecret)
  url.searchParams.set("code", code)

  let response: Response
  try {
    response = await fetch(url, { method: "GET", signal: AbortSignal.timeout(30_000) })
  } catch {
    throw new CoexistenceError("No se pudo contactar a Meta para validar la conexión. Intente de nuevo.")
  }
  const body = asRecord(await response.json().catch(() => null))
  const token = typeof body?.access_token === "string" ? body.access_token : null
  if (!response.ok || !token) {
    // Meta's message is not echoed: it can quote the request, which carries the app secret.
    throw new CoexistenceError(
      "Meta rechazó el código de conexión (vence a los 5 minutos o ya se usó). Vuelva a iniciar la conexión."
    )
  }
  return token
}

async function resolveNumber(
  wabaId: string,
  token: string,
  phoneNumberId: string | undefined
): Promise<{ id: string; display: string | null }> {
  const body = await callGraph(`${wabaId}/phone_numbers?fields=id,display_phone_number`, {
    method: "GET",
    accessToken: token,
    graphVersion: graphVersion(),
  })
  const numbers = (Array.isArray(body.data) ? body.data : []).map(asRecord).filter((n) => n !== null)
  // The id from the browser is only a hint: it must be one of the WABA's numbers.
  const match = phoneNumberId ? numbers.find((n) => n.id === phoneNumberId) : numbers[0]
  if (!match || typeof match.id !== "string") {
    throw new CoexistenceError(
      phoneNumberId
        ? "El número devuelto por el registro no pertenece a la cuenta de WhatsApp conectada."
        : "Meta no devolvió ningún número para esta cuenta de WhatsApp."
    )
  }
  return { id: match.id, display: typeof match.display_phone_number === "string" ? match.display_phone_number : null }
}

/** Finishes Embedded Signup (S2): exchange, subscribe the app to the WABA, resolve and save the number. */
export async function completeCoexistenceSignup(
  input: { code: string; wabaId: string; phoneNumberId?: string; businessId?: string; userId: string },
  now: Date = new Date()
): Promise<{ wabaId: string; phoneNumberId: string; displayPhoneNumber: string | null }> {
  const config = getWhatsAppConfig()
  const appId = config.embeddedSignup.appId
  if (!appId || !config.appSecret) {
    throw new CoexistenceError("Falta configurar META_APP_ID y WHATSAPP_APP_SECRET en el servidor.")
  }

  const token = await exchangeCode(input.code, appId, config.appSecret)

  let number: { id: string; display: string | null }
  try {
    // Without this subscription Meta sends no webhooks for the number (messages, echoes, syncs).
    await callGraph(`${input.wabaId}/subscribed_apps`, { method: "POST", accessToken: token, graphVersion: graphVersion() })
    number = await resolveNumber(input.wabaId, token, input.phoneNumberId)
  } catch (error) {
    if (error instanceof CoexistenceError) throw error
    throw new CoexistenceError(`Meta no completó la conexión: ${metaMessage(error)}`)
  }

  // A new onboarding opens a new 24 h window, so the one-shot syncs are available again.
  const data = {
    coexistenceWabaId: input.wabaId,
    coexistencePhoneNumberId: number.id,
    coexistenceBusinessId: input.businessId ?? null,
    coexistenceOnboardedAt: now,
    coexistenceOnboardedById: input.userId,
    contactsSyncRequestedAt: null,
    contactsSyncRequestId: null,
    historySyncRequestedAt: null,
    historySyncRequestId: null,
  }
  await prisma.whatsAppSettings.upsert({ where: SINGLETON, create: { ...SINGLETON, ...data }, update: data })

  return { wabaId: input.wabaId, phoneNumberId: number.id, displayPhoneNumber: number.display }
}

/** Requests one Coexistence sync (S3). Once per onboarding, within 24 h, on the number the server runs. */
export async function requestCoexistenceSync(
  kind: CoexistenceSyncKind,
  now: Date = new Date()
): Promise<{ requestId: string | null }> {
  const sync = SYNC[kind]
  const settings = await prisma.whatsAppSettings.findUnique({
    where: SINGLETON,
    select: {
      coexistencePhoneNumberId: true,
      coexistenceOnboardedAt: true,
      contactsSyncRequestedAt: true,
      historySyncRequestedAt: true,
    },
  })
  if (!settings?.coexistenceOnboardedAt || !settings.coexistencePhoneNumberId) {
    throw new CoexistenceError("Primero conecte el número con Coexistence.")
  }
  if (now.getTime() - settings.coexistenceOnboardedAt.getTime() > COEXISTENCE_SYNC_WINDOW_MS) {
    throw new CoexistenceError(
      "Pasaron más de 24 horas desde la conexión: Meta ya no permite sincronizar. Hay que desconectar el número desde la app WhatsApp Business y volver a conectarlo."
    )
  }
  if (settings[sync.at]) throw new CoexistenceError(`La sincronización de ${sync.label} ya se solicitó.`)

  const config = getWhatsAppConfig()
  if (!config.enabled) {
    throw new CoexistenceError("Active WHATSAPP_ENABLED antes de sincronizar: si no, los datos llegan pero no se procesan.")
  }
  if (!config.accessToken) {
    throw new CoexistenceError("Falta WHATSAPP_ACCESS_TOKEN en el servidor. Defínalo en Dokploy y redespliegue antes de sincronizar.")
  }
  if (config.phoneNumberId !== settings.coexistencePhoneNumberId) {
    throw new CoexistenceError(
      `WHATSAPP_PHONE_NUMBER_ID del servidor no coincide con el número conectado (${settings.coexistencePhoneNumberId}). Actualice las variables en Dokploy y redespliegue antes de sincronizar.`
    )
  }

  // An AI turn could otherwise run between a live message and the import of that chat's history,
  // and the import moves the AI cursor past both. The switch in the inbox turns it off without a deploy.
  if (kind === "history" && (await isAiGloballyEnabled())) {
    throw new CoexistenceError(
      "Apague la IA antes de sincronizar el historial: Bandeja de WhatsApp → interruptor de IA (no requiere redesplegar)."
    )
  }

  // Claim first: two clicks cannot both reach Meta, and Meta would reject the second anyway.
  const claim = await prisma.whatsAppSettings.updateMany({ where: { ...SINGLETON, [sync.at]: null }, data: { [sync.at]: now } })
  if (claim.count === 0) throw new CoexistenceError(`La sincronización de ${sync.label} ya se solicitó.`)

  let body: Record<string, unknown>
  try {
    body = await callGraph(`${config.phoneNumberId}/smb_app_data`, {
      method: "POST",
      body: { messaging_product: "whatsapp", sync_type: sync.syncType },
      accessToken: config.accessToken,
      graphVersion: graphVersion(),
    })
  } catch (error) {
    await prisma.whatsAppSettings.updateMany({ where: { ...SINGLETON, [sync.at]: now }, data: { [sync.at]: null } })
    throw new CoexistenceError(`Meta rechazó la sincronización de ${sync.label}: ${metaMessage(error)}`)
  }

  const requestId = typeof body.request_id === "string" ? body.request_id : null
  await prisma.whatsAppSettings.updateMany({ where: SINGLETON, data: { [sync.id]: requestId } })
  return { requestId }
}

export interface CoexistenceState {
  /** AI effectively on (env flag and the dashboard switch): blocks the history sync. */
  aiActive: boolean
  appId: string | null
  configId: string | null
  graphVersion: string
  /** Env variables the connect flow still needs. */
  missingConfig: string[]
  whatsappEnabled: boolean
  serverPhoneNumberId: string | null
  wabaId: string | null
  phoneNumberId: string | null
  onboardedAt: string | null
  syncDeadline: string | null
  syncWindowOpen: boolean
  contactsSyncRequestedAt: string | null
  historySyncRequestedAt: string | null
}

export async function getCoexistenceState(now: Date = new Date()): Promise<CoexistenceState> {
  const config = getWhatsAppConfig()
  const settings = await prisma.whatsAppSettings.findUnique({
    where: SINGLETON,
    select: {
      coexistenceWabaId: true,
      coexistencePhoneNumberId: true,
      coexistenceOnboardedAt: true,
      contactsSyncRequestedAt: true,
      contactsSyncRequestId: true,
      historySyncRequestedAt: true,
      historySyncRequestId: true,
    },
  })

  const missingConfig = [
    !config.embeddedSignup.appId && "META_APP_ID",
    !config.embeddedSignup.configId && "WHATSAPP_ES_CONFIG_ID",
    !config.appSecret && "WHATSAPP_APP_SECRET",
  ].filter((name): name is string => Boolean(name))

  const onboardedAt = settings?.coexistenceOnboardedAt ?? null
  const deadline = onboardedAt ? new Date(onboardedAt.getTime() + COEXISTENCE_SYNC_WINDOW_MS) : null

  return {
    aiActive: await isAiGloballyEnabled(),
    appId: config.embeddedSignup.appId ?? null,
    configId: config.embeddedSignup.configId ?? null,
    graphVersion: graphVersion(),
    missingConfig,
    whatsappEnabled: config.enabled,
    serverPhoneNumberId: config.phoneNumberId ?? null,
    wabaId: settings?.coexistenceWabaId ?? null,
    phoneNumberId: settings?.coexistencePhoneNumberId ?? null,
    onboardedAt: onboardedAt?.toISOString() ?? null,
    syncDeadline: deadline?.toISOString() ?? null,
    syncWindowOpen: deadline !== null && now.getTime() <= deadline.getTime(),
    contactsSyncRequestedAt: settings?.contactsSyncRequestedAt?.toISOString() ?? null,
    historySyncRequestedAt: settings?.historySyncRequestedAt?.toISOString() ?? null,
  }
}
