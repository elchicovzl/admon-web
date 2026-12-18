import { beforeEach, describe, expect, it, vi } from "vitest"
import { fixtures } from "./fixtures"
import { splitWebhookPayload } from "../split-payload"

const m = vi.hoisted(() => ({
  processInboundMessage: vi.fn(),
  recordAndApplyStatus: vi.fn(),
  processEcho: vi.fn(),
  importHistoryChunk: vi.fn(),
  applyContactSync: vi.fn(),
  importHistoryItem: vi.fn(),
}))
vi.mock("../coexistence-import", () => ({
  importHistoryChunk: m.importHistoryChunk,
  applyContactSync: m.applyContactSync,
  importHistoryItem: m.importHistoryItem,
}))
vi.mock("../echoes", () => ({ processEcho: m.processEcho }))
vi.mock("../inbound", () => ({ processInboundMessage: m.processInboundMessage }))
vi.mock("../statuses", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../statuses")>()),
  recordAndApplyStatus: m.recordAndApplyStatus,
}))

import { processWebhookEvent } from "../process-event"

const RECEIVED = new Date("2026-10-19T12:00:00Z")

function eventOf(fixture: unknown) {
  const [item] = splitWebhookPayload(fixture)
  return { id: "e1", kind: item.kind, wamid: item.wamid, payload: item.payload }
}

beforeEach(() => vi.clearAllMocks())

describe("processWebhookEvent", () => {
  it("dispatches MESSAGE items to inbound processing", async () => {
    const event = eventOf(fixtures.text)

    await processWebhookEvent(event, RECEIVED)

    expect(m.processInboundMessage).toHaveBeenCalledWith(event.payload, RECEIVED)
  })

  it("applies a delivered status", async () => {
    await processWebhookEvent(eventOf(fixtures.statusDelivered), RECEIVED)

    expect(m.recordAndApplyStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: "DELIVERED", errorCode: null, errorTitle: null })
    )
  })

  it("passes the error code and title of a failed status (S-WC-8)", async () => {
    await processWebhookEvent(eventOf(fixtures.statusFailed), RECEIVED)

    expect(m.recordAndApplyStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        wamid: "wamid.OUT1",
        status: "FAILED",
        errorCode: "131047",
        errorTitle: "Re-engagement message",
        timestamp: new Date(1760000001 * 1000),
      })
    )
  })

  it("ignores untracked statuses", async () => {
    const event = eventOf(fixtures.statusSent)
    ;(event.payload as { item: { status: string } }).item.status = "deleted"

    await processWebhookEvent(event, RECEIVED)

    expect(m.recordAndApplyStatus).not.toHaveBeenCalled()
  })

  it("hands ECHO items to echo reconciliation", async () => {
    const event = eventOf(fixtures.echo)

    await expect(processWebhookEvent(event, RECEIVED)).resolves.toBeUndefined()

    expect(m.processEcho).toHaveBeenCalledWith(event.payload, { eventId: "e1", receivedAt: RECEIVED })

    expect(m.processInboundMessage).not.toHaveBeenCalled()
    expect(m.recordAndApplyStatus).not.toHaveBeenCalled()
  })

  it.each([["unknown", fixtures.unknown]])("has nothing to do for %s items", async (_name, fixture) => {
    await expect(processWebhookEvent(eventOf(fixture), RECEIVED)).resolves.toBeUndefined()

    expect(m.processInboundMessage).not.toHaveBeenCalled()
    expect(m.recordAndApplyStatus).not.toHaveBeenCalled()
    expect(m.importHistoryChunk).not.toHaveBeenCalled()
    expect(m.applyContactSync).not.toHaveBeenCalled()
  })

  function coexistenceDelivery(field: string, value: Record<string, unknown>) {
    return { object: "whatsapp_business_account", entry: [{ id: "WABA1", changes: [{ field, value: { messaging_product: "whatsapp", ...value } }] }] }
  }

  it.each([
    ["MESSAGE", "messages", { from: "573104445566", id: "wamid.H1", timestamp: "1760000000", type: "image", image: { id: "mm1", mime_type: "image/jpeg" } }],
    ["ECHO", "message_echoes", { from: "573197941064", to: "573104445566", id: "wamid.H2", timestamp: "1760000000", type: "document", document: { id: "mm2", mime_type: "application/pdf" } }],
  ])("imports a history %s (field history) inertly instead of processing it live", async (kind, key, item) => {
    const event = eventOf(coexistenceDelivery("history", { metadata: { display_phone_number: "573197941064", phone_number_id: "P1" }, [key]: [item] }))
    expect(event.kind).toBe(kind)

    await processWebhookEvent(event, RECEIVED)

    expect(m.importHistoryItem).toHaveBeenCalledWith(event.payload, kind, RECEIVED)
    expect(m.processInboundMessage).not.toHaveBeenCalled()
    expect(m.processEcho).not.toHaveBeenCalled()
  })

  it("imports a Coexistence history chunk (S4)", async () => {
    const event = eventOf(coexistenceDelivery("history", { history: [{ threads: [] }] }))
    expect(event.kind).toBe("OTHER")

    await processWebhookEvent(event, RECEIVED)

    expect(m.importHistoryChunk).toHaveBeenCalledWith(event.payload, RECEIVED)
    expect(m.applyContactSync).not.toHaveBeenCalled()
  })

  it("applies a Coexistence contact sync (S5)", async () => {
    const event = eventOf(coexistenceDelivery("smb_app_state_sync", { state_sync: [] }))

    await processWebhookEvent(event, RECEIVED)

    expect(m.applyContactSync).toHaveBeenCalledWith(event.payload)
    expect(m.importHistoryChunk).not.toHaveBeenCalled()
  })

  it("propagates processor errors so the raw event is retried (S-WC-9)", async () => {
    m.processInboundMessage.mockRejectedValue(new Error("boom"))

    await expect(processWebhookEvent(eventOf(fixtures.text), RECEIVED)).rejects.toThrow("boom")
  })
})
