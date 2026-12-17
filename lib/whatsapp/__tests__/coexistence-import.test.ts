import { Prisma } from "@prisma/client"
import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  messageCreateMany: vi.fn(),
  messageAggregate: vi.fn(),
  applyClientMatch: vi.fn(),
  conversationUpdateMany: vi.fn(),
  contactFindUnique: vi.fn(),
  contactUpsert: vi.fn(),
  contactUpdateMany: vi.fn(),
  contactUpdate: vi.fn(),
  upsertAndMatchContact: vi.fn(),
  getOrCreateConversation: vi.fn(),
}))

vi.mock("@/lib/db/prisma", () => ({
  default: {
    whatsAppMessage: { createMany: m.messageCreateMany, aggregate: m.messageAggregate },
    conversation: { updateMany: m.conversationUpdateMany },
    whatsAppContact: { findUnique: m.contactFindUnique, upsert: m.contactUpsert, updateMany: m.contactUpdateMany, update: m.contactUpdate },
  },
}))
vi.mock("../contacts", () => ({ resolveContact: m.upsertAndMatchContact, applyClientMatch: m.applyClientMatch }))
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
  m.contactUpdate.mockImplementation(async ({ where, data }) => ({ id: where.id, clientId: null, matchLocked: false, ...data }))
})

describe("importHistoryChunk (S4)", () => {
  it("creates the conversation as HUMAN with a HISTORY_IMPORT audit event from the oldest message", async () => {
    await importHistoryChunk(historyPayload([{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads: [thread] }]), RECEIVED)

    expect(m.upsertAndMatchContact).toHaveBeenCalledWith({ waId: CLIENT, userId: null, seenAt: new Date(1760000120 * 1000) })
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

  it("uses the thread id when context is missing and imports a thread identified only by user id", async () => {
    const noContext = { id: CLIENT, messages: thread.messages.slice(0, 1) }
    const noPhone = { context: { user_id: "CO.123" }, messages: thread.messages.slice(0, 1) }

    await importHistoryChunk(historyPayload([{ threads: [noContext, noPhone] }]), RECEIVED)

    expect(m.upsertAndMatchContact).toHaveBeenCalledTimes(2)
    expect(m.upsertAndMatchContact).toHaveBeenCalledWith(expect.objectContaining({ waId: CLIENT }))
    expect(m.upsertAndMatchContact).toHaveBeenCalledWith(expect.objectContaining({ waId: null, userId: "CO.123" }))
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
    expect(m.applyClientMatch).toHaveBeenCalledWith(expect.objectContaining({ id: "contact-9", userId: "CO.1" }))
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

  it("stores the user id on an existing phone contact (S5)", async () => {
    m.contactUpsert.mockResolvedValue({ id: "contact-9", waId: CLIENT, userId: null, clientId: null, matchLocked: false })
    m.contactUpdate.mockResolvedValue({ id: "contact-9", waId: CLIENT, userId: "CO.1" })

    await applyContactSync(
      syncPayload([{ type: "contact", contact: { full_name: "Juan", phone_number: CLIENT, user_id: "CO.1" }, action: "add" }])
    )

    expect(m.contactUpdate).toHaveBeenCalledWith({ where: { id: "contact-9" }, data: { userId: "CO.1" } })
  })

  it("adopts the phone into a contact that only had the user id (username customer wrote first)", async () => {
    m.contactFindUnique.mockResolvedValueOnce({ id: "u1", waId: null, userId: "CO.1" }).mockResolvedValueOnce(null)
    m.contactUpdate.mockResolvedValue({ id: "u1", waId: CLIENT, userId: "CO.1", clientId: null, matchLocked: false })

    await applyContactSync(
      syncPayload([{ type: "contact", contact: { full_name: "Juan", phone_number: CLIENT, user_id: "CO.1" }, action: "add" }])
    )

    expect(m.contactUpdate).toHaveBeenCalledWith({ where: { id: "u1" }, data: { waId: CLIENT, phoneBookName: "Juan" } })
    expect(m.contactUpsert).not.toHaveBeenCalled()
    expect(m.applyClientMatch).toHaveBeenCalledWith(expect.objectContaining({ id: "u1", waId: CLIENT }))
  })

  it("keeps the phone-book name of a contact that has only a user id", async () => {
    m.contactUpsert.mockResolvedValue({ id: "u2", waId: null, userId: "CO.2" })

    await applyContactSync(syncPayload([{ type: "contact", contact: { full_name: "Ana", user_id: "CO.2" }, action: "add" }]))

    expect(m.contactUpsert).toHaveBeenCalledWith({
      where: { userId: "CO.2" },
      create: { userId: "CO.2", phoneBookName: "Ana" },
      update: { phoneBookName: "Ana" },
    })
  })

  it("treats a customer message without phone as inbound even in a phone thread (R3)", async () => {
    const payload = historyPayload([
      {
        threads: [
          {
            id: CLIENT,
            context: { wa_id: CLIENT, user_id: "CO.5" },
            messages: [{ from_user_id: "CO.5", id: "wamid.HX1", timestamp: "1760000000", type: "text", text: { body: "hola" } }],
          },
        ],
      },
    ])
    delete (payload.value as { metadata?: unknown }).metadata

    await importHistoryChunk(payload, RECEIVED)

    expect(m.messageCreateMany.mock.calls[0][0].data[0].direction).toBe("IN")
  })

  it("imports a history thread that has only a user id (S5)", async () => {
    const userThread = {
      context: { user_id: "CO.7" },
      messages: [
        { from_user_id: "CO.7", id: "wamid.HU1", timestamp: "1760000000", type: "text", text: { body: "hola" } },
        { from: BUSINESS, id: "wamid.HU2", timestamp: "1760000060", type: "text", text: { body: "buenas" } },
      ],
    }
    m.contactFindUnique.mockResolvedValue(null)
    m.upsertAndMatchContact.mockResolvedValue({ id: "u7", waId: null, userId: "CO.7" })

    await importHistoryChunk(historyPayload([{ threads: [userThread] }]), RECEIVED)

    expect(m.upsertAndMatchContact).toHaveBeenCalledWith({ waId: null, userId: "CO.7", seenAt: new Date(1760000060 * 1000) })
    const rows = m.messageCreateMany.mock.calls[0][0].data
    expect(rows.map((r: { direction: string }) => r.direction)).toEqual(["IN", "OUT"])
  })

  it("never creates a contact with a user id another contact owns: the batch goes on (customer changed number)", async () => {
    m.contactUpsert
      .mockResolvedValueOnce({ id: "new-1", waId: "573000000002", userId: null, clientId: null, matchLocked: false })
      .mockResolvedValueOnce({ id: "new-2", waId: "573000000003", userId: null, clientId: null, matchLocked: false })
    m.contactUpdate.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "t" }))

    await expect(
      applyContactSync(
        syncPayload([
          { type: "contact", contact: { full_name: "Nuevo número", phone_number: "573000000002", user_id: "CO.X" }, action: "add" },
          { type: "contact", contact: { full_name: "Otro", phone_number: "573000000003" }, action: "add" },
        ])
      )
    ).resolves.toBeUndefined()

    // Created without the user id; it is attached afterwards only if free.
    expect(m.contactUpsert.mock.calls[0][0].create).toEqual({ waId: "573000000002", phoneBookName: "Nuevo número" })
    expect(m.contactUpsert).toHaveBeenCalledTimes(2)
  })

  it("skips entries that are not contacts or have neither phone nor user id", async () => {
    await applyContactSync(
      syncPayload([
        { type: "label", action: "add" },
        { type: "contact", contact: { full_name: "Sin datos" }, action: "add" },
      ])
    )

    expect(m.contactUpsert).not.toHaveBeenCalled()
    expect(m.contactUpdateMany).not.toHaveBeenCalled()
  })
})
