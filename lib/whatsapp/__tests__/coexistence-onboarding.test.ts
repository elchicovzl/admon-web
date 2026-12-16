import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  upsert: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  config: vi.fn(),
  fetch: vi.fn(),
  aiOn: vi.fn(),
}))
vi.mock("../transitions", () => ({ isAiGloballyEnabled: m.aiOn }))

vi.mock("@/lib/db/prisma", () => ({
  default: { whatsAppSettings: { upsert: m.upsert, findUnique: m.findUnique, updateMany: m.updateMany } },
}))
vi.mock("@/lib/config/runtime-config", () => ({ getWhatsAppConfig: m.config }))

import {
  CoexistenceError,
  completeCoexistenceSignup,
  getCoexistenceState,
  requestCoexistenceSync,
} from "../coexistence-onboarding"

const NOW = new Date("2026-12-17T15:00:00Z")
const ONBOARDED = new Date("2026-12-17T10:00:00Z")
const SECRET = "app-secret-value"

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

const baseConfig = {
  enabled: true,
  appSecret: SECRET,
  accessToken: "env-token",
  phoneNumberId: "PN1",
  graphVersion: "v25.0",
  embeddedSignup: { appId: "APP1", configId: "CFG1" },
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal("fetch", m.fetch)
  m.config.mockReturnValue(baseConfig)
  m.upsert.mockResolvedValue({})
  m.updateMany.mockResolvedValue({ count: 1 })
  m.aiOn.mockResolvedValue(false)
})

describe("completeCoexistenceSignup (S2)", () => {
  function graphHappyPath() {
    m.fetch
      .mockResolvedValueOnce(json({ access_token: "BUSINESS-TOKEN", token_type: "bearer" }))
      .mockResolvedValueOnce(json({ success: true }))
      .mockResolvedValueOnce(json({ data: [{ id: "PN1", display_phone_number: "+57 300 111 2233" }] }))
  }

  it("exchanges the code, subscribes the app to the WABA, resolves the number and saves the onboarding", async () => {
    graphHappyPath()

    const result = await completeCoexistenceSignup(
      { code: "CODE1", wabaId: "WABA1", phoneNumberId: "PN1", businessId: "BIZ1", userId: "admin-1" },
      NOW
    )

    const [exchangeUrl] = m.fetch.mock.calls[0]
    const url = new URL(String(exchangeUrl))
    expect(url.pathname).toBe("/v25.0/oauth/access_token")
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: "APP1", client_secret: SECRET, code: "CODE1" })

    expect(String(m.fetch.mock.calls[1][0])).toBe("https://graph.facebook.com/v25.0/WABA1/subscribed_apps")
    expect(m.fetch.mock.calls[1][1]).toMatchObject({ method: "POST", headers: expect.objectContaining({ Authorization: "Bearer BUSINESS-TOKEN" }) })
    expect(String(m.fetch.mock.calls[2][0])).toBe("https://graph.facebook.com/v25.0/WABA1/phone_numbers?fields=id,display_phone_number")

    const saved = {
      coexistenceWabaId: "WABA1",
      coexistencePhoneNumberId: "PN1",
      coexistenceBusinessId: "BIZ1",
      coexistenceOnboardedAt: NOW,
      coexistenceOnboardedById: "admin-1",
      contactsSyncRequestedAt: null,
      contactsSyncRequestId: null,
      historySyncRequestedAt: null,
      historySyncRequestId: null,
    }
    expect(m.upsert).toHaveBeenCalledWith({ where: { id: "singleton" }, create: { id: "singleton", ...saved }, update: saved })
    expect(result).toEqual({ wabaId: "WABA1", phoneNumberId: "PN1", displayPhoneNumber: "+57 300 111 2233" })
  })

  it("takes the first number of the WABA when the signup event had no phone number id", async () => {
    graphHappyPath()

    const result = await completeCoexistenceSignup({ code: "CODE1", wabaId: "WABA1", userId: "admin-1" }, NOW)

    expect(result.phoneNumberId).toBe("PN1")
    expect(m.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ coexistencePhoneNumberId: "PN1" }) }))
  })

  it("rejects a phone number id that does not belong to the connected WABA, saving nothing", async () => {
    graphHappyPath()

    await expect(
      completeCoexistenceSignup({ code: "CODE1", wabaId: "WABA1", phoneNumberId: "FOREIGN", userId: "admin-1" }, NOW)
    ).rejects.toThrow(CoexistenceError)
    expect(m.upsert).not.toHaveBeenCalled()
  })

  it("refuses when META_APP_ID or the app secret is missing, without calling Meta", async () => {
    m.config.mockReturnValue({ ...baseConfig, embeddedSignup: { appId: undefined, configId: "CFG1" } })

    await expect(completeCoexistenceSignup({ code: "C", wabaId: "W", userId: "u" }, NOW)).rejects.toThrow(CoexistenceError)
    expect(m.fetch).not.toHaveBeenCalled()
  })

  it("reports a rejected code without leaking the app secret and saves nothing", async () => {
    m.fetch.mockResolvedValueOnce(json({ error: { message: `Invalid code; client_secret=${SECRET}`, code: 100 } }, 400))

    const error = await completeCoexistenceSignup({ code: "OLD", wabaId: "W", userId: "u" }, NOW).catch((e) => e)

    expect(error).toBeInstanceOf(CoexistenceError)
    expect(error.message).toContain("código")
    expect(error.message).not.toContain(SECRET)
    expect(m.upsert).not.toHaveBeenCalled()
  })
})

describe("requestCoexistenceSync (S3)", () => {
  const onboarded = {
    coexistencePhoneNumberId: "PN1",
    coexistenceOnboardedAt: ONBOARDED,
    contactsSyncRequestedAt: null,
    historySyncRequestedAt: null,
  }

  it.each([
    ["contacts", "smb_app_state_sync", "contactsSyncRequestedAt", "contactsSyncRequestId"],
    ["history", "history", "historySyncRequestedAt", "historySyncRequestId"],
  ] as const)("claims the one-shot %s sync, calls smb_app_data with the env token and stores the request id", async (kind, syncType, atField, idField) => {
    m.findUnique.mockResolvedValue(onboarded)
    m.fetch.mockResolvedValueOnce(json({ messaging_product: "whatsapp", request_id: "REQ-9" }))

    await expect(requestCoexistenceSync(kind, NOW)).resolves.toEqual({ requestId: "REQ-9" })

    expect(m.updateMany).toHaveBeenNthCalledWith(1, { where: { id: "singleton", [atField]: null }, data: { [atField]: NOW } })
    expect(String(m.fetch.mock.calls[0][0])).toBe("https://graph.facebook.com/v25.0/PN1/smb_app_data")
    const init = m.fetch.mock.calls[0][1]
    expect(init.headers.Authorization).toBe("Bearer env-token")
    expect(JSON.parse(init.body)).toEqual({ messaging_product: "whatsapp", sync_type: syncType })
    expect(m.updateMany).toHaveBeenNthCalledWith(2, { where: { id: "singleton" }, data: { [idField]: "REQ-9" } })
  })

  it("refuses before onboarding", async () => {
    m.findUnique.mockResolvedValue(null)
    await expect(requestCoexistenceSync("contacts", NOW)).rejects.toThrow("Primero conecte el número")
    expect(m.fetch).not.toHaveBeenCalled()
  })

  it("refuses after the 24 h window", async () => {
    m.findUnique.mockResolvedValue({ ...onboarded, coexistenceOnboardedAt: new Date("2026-12-16T14:59:00Z") })
    await expect(requestCoexistenceSync("history", NOW)).rejects.toThrow("24 horas")
    expect(m.fetch).not.toHaveBeenCalled()
  })

  it("refuses a second request of the same sync", async () => {
    m.findUnique.mockResolvedValue({ ...onboarded, historySyncRequestedAt: ONBOARDED })
    await expect(requestCoexistenceSync("history", NOW)).rejects.toThrow("ya se solicitó")
    expect(m.fetch).not.toHaveBeenCalled()
  })

  it("refuses a concurrent duplicate that lost the claim", async () => {
    m.findUnique.mockResolvedValue(onboarded)
    m.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(requestCoexistenceSync("contacts", NOW)).rejects.toThrow("ya se solicitó")
    expect(m.fetch).not.toHaveBeenCalled()
  })

  it("refuses while WhatsApp is disabled or the server number differs from the connected one", async () => {
    m.findUnique.mockResolvedValue(onboarded)
    m.config.mockReturnValue({ ...baseConfig, enabled: false })
    await expect(requestCoexistenceSync("contacts", NOW)).rejects.toThrow("WHATSAPP_ENABLED")

    m.config.mockReturnValue({ ...baseConfig, phoneNumberId: "OTHER" })
    await expect(requestCoexistenceSync("contacts", NOW)).rejects.toThrow("WHATSAPP_PHONE_NUMBER_ID")
    expect(m.fetch).not.toHaveBeenCalled()
  })

  it("refuses the history sync while the AI is on (env and dashboard switch), but not the contacts sync (S6b)", async () => {
    m.findUnique.mockResolvedValue(onboarded)
    m.aiOn.mockResolvedValue(true)

    await expect(requestCoexistenceSync("history", NOW)).rejects.toThrow("Apague la IA")
    expect(m.fetch).not.toHaveBeenCalled()
    expect(m.updateMany).not.toHaveBeenCalled()

    m.fetch.mockResolvedValueOnce(json({ messaging_product: "whatsapp", request_id: "REQ-1" }))
    await expect(requestCoexistenceSync("contacts", NOW)).resolves.toEqual({ requestId: "REQ-1" })
  })

  it("reports a missing access token as such, not as a phone number mismatch (S6c)", async () => {
    m.findUnique.mockResolvedValue(onboarded)
    m.config.mockReturnValue({ ...baseConfig, accessToken: undefined })

    const error = await requestCoexistenceSync("contacts", NOW).catch((e) => e)

    expect(error.message).toContain("WHATSAPP_ACCESS_TOKEN")
    expect(error.message).not.toContain("no coincide")
    expect(m.fetch).not.toHaveBeenCalled()
  })

  it("releases the claim when Meta rejects the call, so it can be retried", async () => {
    m.findUnique.mockResolvedValue(onboarded)
    m.fetch.mockResolvedValueOnce(json({ error: { message: "Unsupported", code: 100 } }, 400))

    await expect(requestCoexistenceSync("contacts", NOW)).rejects.toThrow(CoexistenceError)
    expect(m.updateMany).toHaveBeenLastCalledWith({
      where: { id: "singleton", contactsSyncRequestedAt: NOW },
      data: { contactsSyncRequestedAt: null },
    })
  })
})

describe("getCoexistenceState", () => {
  it("reports config readiness, onboarding and the sync deadline", async () => {
    m.findUnique.mockResolvedValue({
      coexistenceWabaId: "WABA1",
      coexistencePhoneNumberId: "PN1",
      coexistenceOnboardedAt: ONBOARDED,
      contactsSyncRequestedAt: ONBOARDED,
      contactsSyncRequestId: "R1",
      historySyncRequestedAt: null,
      historySyncRequestId: null,
    })

    await expect(getCoexistenceState(NOW)).resolves.toEqual({
      aiActive: false,
      appId: "APP1",
      configId: "CFG1",
      graphVersion: "v25.0",
      missingConfig: [],
      whatsappEnabled: true,
      serverPhoneNumberId: "PN1",
      wabaId: "WABA1",
      phoneNumberId: "PN1",
      onboardedAt: ONBOARDED.toISOString(),
      syncDeadline: "2026-12-18T10:00:00.000Z",
      syncWindowOpen: true,
      contactsSyncRequestedAt: ONBOARDED.toISOString(),
      historySyncRequestedAt: null,
    })
  })

  it("lists the missing settings when the app is not configured", async () => {
    m.config.mockReturnValue({ ...baseConfig, appSecret: undefined, embeddedSignup: {} })
    m.findUnique.mockResolvedValue(null)

    const state = await getCoexistenceState(NOW)

    expect(state.missingConfig).toEqual(["META_APP_ID", "WHATSAPP_ES_CONFIG_ID", "WHATSAPP_APP_SECRET"])
    expect(state.onboardedAt).toBeNull()
    expect(state.syncWindowOpen).toBe(false)
  })
})
