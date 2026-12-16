import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  messageCreateMany: vi.fn(),
  messageAggregate: vi.fn(),
  applyClientMatch: vi.fn(),
  conversationUpdateMany: vi.fn(),
  contactFindUnique: vi.fn(),
  contactUpsert: vi.fn(),
  contactUpdateMany: vi.fn(),
  upsertAndMatchContact: vi.fn(),
  getOrCreateConversation: vi.fn(),
}))

vi.mock("@/lib/db/prisma", () => ({
  default: {
    whatsAppMessage: { createMany: m.messageCreateMany, aggregate: m.messageAggregate },
    conversation: { updateMany: m.conversationUpdateMany },
    whatsAppContact: { findUnique: m.contactFindUnique, upsert: m.contactUpsert, updateMany: m.contactUpdateMany },
  },
}))
vi.mock("../contacts", () => ({ upsertAndMatchContact: m.upsertAndMatchContact, applyClientMatch: m.applyClientMatch }))
vi.mock("../inbound", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../inbound")>()),
  getOrCreateConversation: m.getOrCreateConversation,
}))

import { applyContactSync, importHistoryChunk } from "../coexistence-import"

const BUSINESS = "573001112233"
const CLIENT = "573104445566"
const RECEIVED = new Date("2026-12-16T12:00:00Z")
/** createdAt the database gives the imported rows: after the event was picked up. */
const INSERTED_AT = new Date("2026-12-16T12:00:03Z")
const contact = { id: "contact-1", waId: CLIENT }
const conversation = { id: "conv-1" }

function historyPayload(history: unknown[]) {
  return {
    field: "history",
    value: {
      messaging_product: "whatsapp",
      metadata: { display_phone_number: "+57 300 111 2233", phone_number_id: "PN1" },
      history,
    },
  }
}

const thread = {
  id: CLIENT,
  context: { wa_id: CLIENT },
  messages: [
    { from: CLIENT, id: "wamid.H1", timestamp: "1760000000", type: "text", text: { body: "Hola, ¿siguen abiertos?" }, history_context: { status: "READ" } },
    { from: BUSINESS, id: "wamid.H2", timestamp: "1760000060", type: "text", text: { body: "Sí, hasta las 5" }, history_context: { status: "DELIVERED" } },
    { from: CLIENT, id: "wamid.H3", timestamp: "1760000120", type: "image", image: { id: "media-1", mime_type: "image/jpeg", caption: "cédula" }, history_context: { status: "READ" } },
  ],
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
  m.contactFindUnique.mockResolvedValue(null)
  m.upsertAndMatchContact.mockResolvedValue(contact)
  m.getOrCreateConversation.mockResolvedValue(conversation)
  m.messageCreateMany.mockResolvedValue({ count: 3 })
  m.conversationUpdateMany.mockResolvedValue({ count: 1 })
  m.messageAggregate.mockResolvedValue({ _max: { createdAt: INSERTED_AT } })
  m.contactUpsert.mockResolvedValue({ id: "contact-9", clientId: null, matchLocked: false })
})

describe("importHistoryChunk (S4)", () => {
  it("creates the conversation as HUMAN with a HISTORY_IMPORT audit event from the oldest message", async () => {
    await importHistoryChunk(historyPayload([{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads: [thread] }]), RECEIVED)

    expect(m.upsertAndMatchContact).toHaveBeenCalledWith({ waId: CLIENT, seenAt: new Date(1760000120 * 1000) })
    expect(m.getOrCreateConversation).toHaveBeenCalledWith(contact, new Date(1760000000 * 1000), {
      status: "HUMAN",
      event: "HISTORY_IMPORT",
      actor: "SYSTEM",
    })
  })

  it("reuses an existing contact without touching it", async () => {
    m.contactFindUnique.mockResolvedValue(contact)

    await importHistoryChunk(historyPayload([{ threads: [thread] }]), RECEIVED)

    expect(m.contactFindUnique).toHaveBeenCalledWith({ where: { waId: CLIENT } })
    expect(m.upsertAndMatchContact).not.toHaveBeenCalled()
    expect(m.getOrCreateConversation).toHaveBeenCalledWith(contact, expect.any(Date), expect.any(Object))
  })

  it("stores IN from the client and OUT from the business, idempotent by wamid, without media rows (A1)", async () => {
    await importHistoryChunk(historyPayload([{ threads: [thread] }]), RECEIVED)

    expect(m.messageCreateMany).toHaveBeenCalledWith({
      skipDuplicates: true,
      data: [
        {
          conversationId: "conv-1",
          wamid: "wamid.H1",
          direction: "IN",
          source: "CLIENT",
          type: "TEXT",
          text: "Hola, ¿siguen abiertos?",
          status: "RECEIVED",
          statusRank: 0,
          contextWamid: null,
          timestamp: new Date(1760000000 * 1000),
          sentAt: null,
        },
        {
          conversationId: "conv-1",
          wamid: "wamid.H2",
          direction: "OUT",
          source: "PHONE_APP",
          type: "TEXT",
          text: "Sí, hasta las 5",
          status: "DELIVERED",
          statusRank: 2,
          contextWamid: null,
          timestamp: new Date(1760000060 * 1000),
          sentAt: new Date(1760000060 * 1000),
        },
        {
          conversationId: "conv-1",
          wamid: "wamid.H3",
          direction: "IN",
          source: "CLIENT",
          type: "IMAGE",
          text: "cédula",
          status: "RECEIVED",
          statusRank: 0,
          contextWamid: null,
          timestamp: new Date(1760000120 * 1000),
          sentAt: null,
        },
      ],
    })
  })

  it("only moves lastMessageAt/preview forward and advances the AI cursor past the imported rows, never the window or unread count", async () => {
    await importHistoryChunk(historyPayload([{ threads: [thread] }]), RECEIVED)

    const newest = new Date(1760000120 * 1000)
    expect(m.conversationUpdateMany).toHaveBeenCalledWith({
      where: { id: "conv-1", lastMessageAt: { lte: newest } },
      data: { lastMessageAt: newest, lastMessagePreview: "cédula" },
    })
    // The cursor is the newest createdAt of the thread's rows (set by the database), not the
    // time the event was picked up: the AI picks IN rows with createdAt > aiCursorAt.
    expect(m.messageAggregate).toHaveBeenCalledWith({
      where: { conversationId: "conv-1", wamid: { in: ["wamid.H1", "wamid.H2", "wamid.H3"] } },
      _max: { createdAt: true },
    })
    expect(m.conversationUpdateMany).toHaveBeenCalledWith({
      where: { id: "conv-1", OR: [{ aiCursorAt: null }, { aiCursorAt: { lt: INSERTED_AT } }] },
      data: { aiCursorAt: INSERTED_AT },
    })
    for (const [call] of m.conversationUpdateMany.mock.calls) {
      expect(call.data).not.toHaveProperty("lastInboundAt")
      expect(call.data).not.toHaveProperty("unreadCount")
      expect(call.data).not.toHaveProperty("status")
    }
  })

  it("still advances the AI cursor on a redelivery where every message was already stored", async () => {
    m.messageCreateMany.mockResolvedValue({ count: 0 })

    await importHistoryChunk(historyPayload([{ threads: [thread] }]), RECEIVED)

    expect(m.conversationUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { aiCursorAt: INSERTED_AT } }))
  })

  it("falls back to 'not the client' for direction when the business number is missing", async () => {
    const payload = historyPayload([{ threads: [thread] }])
    delete (payload.value as { metadata?: unknown }).metadata

    await importHistoryChunk(payload, RECEIVED)

    const rows = m.messageCreateMany.mock.calls[0][0].data
    expect(rows.map((r: { direction: string }) => r.direction)).toEqual(["IN", "OUT", "IN"])
  })

  it("uses the thread id when context is missing and skips threads without a usable phone", async () => {
    const noContext = { id: CLIENT, messages: thread.messages.slice(0, 1) }
    const noPhone = { context: { user_id: "CO.123" }, messages: thread.messages.slice(0, 1) }

    await importHistoryChunk(historyPayload([{ threads: [noContext, noPhone] }]), RECEIVED)

    expect(m.upsertAndMatchContact).toHaveBeenCalledTimes(1)
    expect(m.upsertAndMatchContact).toHaveBeenCalledWith(expect.objectContaining({ waId: CLIENT }))
  })

  it("ignores a declined history sync (2593109) and writes nothing", async () => {
    await importHistoryChunk(
      historyPayload([{ errors: [{ code: 2593109, title: "History sync is turned off by the business from the WhatsApp Business App" }] }]),
      RECEIVED
    )

    expect(m.getOrCreateConversation).not.toHaveBeenCalled()
    expect(m.messageCreateMany).not.toHaveBeenCalled()
    expect(console.warn).toHaveBeenCalledWith("WhatsApp history sync error", "2593109")
  })
})

describe("applyContactSync (S5)", () => {
  function syncPayload(stateSync: unknown[]) {
    return { field: "smb_app_state_sync", value: { messaging_product: "whatsapp", state_sync: stateSync } }
  }

  it("stores the phone-book name of an added or edited contact, creating the contact when missing", async () => {
    await applyContactSync(
      syncPayload([
        { type: "contact", contact: { full_name: "Juan Pérez", first_name: "Juan", phone_number: "+57 310 444 5566", user_id: "CO.1" }, action: "add" },
      ])
    )

    expect(m.contactUpsert).toHaveBeenCalledWith({
      where: { waId: CLIENT },
      create: { waId: CLIENT, phoneBookName: "Juan Pérez" },
      update: { phoneBookName: "Juan Pérez" },
    })
    // Same Client matching as every other contact (S5: "Client match as usual").
    expect(m.applyClientMatch).toHaveBeenCalledWith({ id: "contact-9", clientId: null, matchLocked: false })
  })

  it("falls back to the first name and clears the name on remove", async () => {
    await applyContactSync(
      syncPayload([
        { type: "contact", contact: { first_name: "Ana", phone_number: "573001234567" }, action: "add" },
        { type: "contact", contact: { phone_number: CLIENT }, action: "remove" },
      ])
    )

    expect(m.contactUpsert).toHaveBeenCalledWith(expect.objectContaining({ update: { phoneBookName: "Ana" } }))
    expect(m.contactUpdateMany).toHaveBeenCalledWith({ where: { waId: CLIENT }, data: { phoneBookName: null } })
  })

  it("skips entries that are not contacts or have no usable phone", async () => {
    await applyContactSync(
      syncPayload([
        { type: "label", action: "add" },
        { type: "contact", contact: { full_name: "Sin número", user_id: "CO.9" }, action: "add" },
      ])
    )

    expect(m.contactUpsert).not.toHaveBeenCalled()
    expect(m.contactUpdateMany).not.toHaveBeenCalled()
  })
})
