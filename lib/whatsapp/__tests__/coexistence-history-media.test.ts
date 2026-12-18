import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  messageFindUnique: vi.fn(),
  messageCreate: vi.fn(),
  messageUpdate: vi.fn(),
  conversationUpdateMany: vi.fn(),
  contactFindUnique: vi.fn(),
  resolveContact: vi.fn(),
  getOrCreateConversation: vi.fn(),
  enqueueMediaDownload: vi.fn(),
}))

vi.mock("@/lib/db/prisma", () => ({
  default: {
    whatsAppMessage: { findUnique: m.messageFindUnique, create: m.messageCreate, update: m.messageUpdate },
    conversation: { updateMany: m.conversationUpdateMany },
    whatsAppContact: { findUnique: m.contactFindUnique },
  },
}))
vi.mock("../contacts", () => ({ resolveContact: m.resolveContact, applyClientMatch: vi.fn() }))
vi.mock("../inbound", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../inbound")>()),
  getOrCreateConversation: m.getOrCreateConversation,
  enqueueMediaDownload: m.enqueueMediaDownload,
}))

import { importHistoryItem } from "../coexistence-import"

const BUSINESS = "573197941064"
const CLIENT = "573104445566"
const RECEIVED = new Date("2026-12-17T23:50:00Z")
const TS = new Date(1760000000 * 1000)

function messagePayload(item: Record<string, unknown>) {
  return { field: "history", metadata: { display_phone_number: "+57 319 794 1064" }, contacts: [], item }
}

beforeEach(() => {
  vi.resetAllMocks()
  m.contactFindUnique.mockResolvedValue({ id: "c1", waId: CLIENT })
  m.getOrCreateConversation.mockResolvedValue({ id: "conv-1" })
  m.messageFindUnique.mockResolvedValue(null)
  m.messageCreate.mockResolvedValue({ id: "msg-1", media: { id: "media-1" } })
  m.conversationUpdateMany.mockResolvedValue({ count: 1 })
})

describe("importHistoryItem: history media sent as messages/echoes (field history)", () => {
  it("imports a customer's media message inertly: HUMAN conversation, no transition/unread/lead, media downloaded", async () => {
    await importHistoryItem(
      messagePayload({ from: CLIENT, from_user_id: "CO.5", id: "wamid.M1", timestamp: "1760000000", type: "image", image: { id: "meta-media-1", mime_type: "image/jpeg", caption: "cédula" } }),
      "MESSAGE",
      RECEIVED
    )

    expect(m.getOrCreateConversation).toHaveBeenCalledWith({ id: "c1", waId: CLIENT }, TS, { status: "HUMAN", event: "HISTORY_IMPORT", actor: "SYSTEM" })
    expect(m.messageCreate).toHaveBeenCalledWith({
      data: {
        conversationId: "conv-1",
        wamid: "wamid.M1",
        direction: "IN",
        source: "CLIENT",
        type: "IMAGE",
        text: "cédula",
        status: "RECEIVED",
        statusRank: 0,
        contextWamid: null,
        timestamp: TS,
        sentAt: null,
        media: { create: { metaMediaId: "meta-media-1", mimeType: "image/jpeg", sha256: null, fileName: null, status: "PENDING" } },
      },
      select: { id: true, createdAt: true, media: { select: { id: true } } },
    })
    expect(m.enqueueMediaDownload).toHaveBeenCalledWith("msg-1")
    for (const [call] of m.conversationUpdateMany.mock.calls) {
      expect(call.data).not.toHaveProperty("unreadCount")
      expect(call.data).not.toHaveProperty("lastInboundAt")
    }
  })

  it("imports an echo (business sent it from the phone) as OUTBOUND PHONE_APP, customer from `to`", async () => {
    await importHistoryItem(
      messagePayload({ from: BUSINESS, to: CLIENT, to_user_id: "CO.5", id: "wamid.E1", timestamp: "1760000000", type: "document", document: { id: "meta-doc", mime_type: "application/pdf", filename: "rut.pdf" } }),
      "ECHO",
      RECEIVED
    )

    expect(m.contactFindUnique).toHaveBeenCalledWith({ where: { waId: CLIENT } })
    expect(m.messageCreate.mock.calls[0][0].data).toMatchObject({ direction: "OUT", source: "PHONE_APP", status: "SENT", statusRank: 1, sentAt: TS, type: "DOCUMENT" })
  })

  it("completes a placeholder imported from the thread with its real media (same wamid)", async () => {
    m.messageFindUnique.mockResolvedValue({ id: "old-1", media: null })
    m.messageUpdate.mockResolvedValue({ id: "old-1", media: { id: "media-9" } })

    await importHistoryItem(
      messagePayload({ from: CLIENT, id: "wamid.M2", timestamp: "1760000000", type: "audio", audio: { id: "meta-audio", mime_type: "audio/ogg" } }),
      "MESSAGE",
      RECEIVED
    )

    expect(m.messageCreate).not.toHaveBeenCalled()
    expect(m.messageUpdate).toHaveBeenCalledWith({
      where: { id: "old-1" },
      data: {
        type: "AUDIO",
        media: { create: { metaMediaId: "meta-audio", mimeType: "audio/ogg", sha256: null, fileName: null, status: "PENDING" } },
      },
      select: { id: true, media: { select: { id: true } } },
    })
    expect(m.enqueueMediaDownload).toHaveBeenCalledWith("old-1")
  })

  it("moves the AI cursor past an imported customer message (forward only), so the AI never answers it", async () => {
    const createdAt = new Date("2026-12-17T23:51:00Z")
    m.messageCreate.mockResolvedValue({ id: "msg-1", createdAt, media: { id: "media-1" } })

    await importHistoryItem(
      messagePayload({ from: CLIENT, id: "wamid.M4", timestamp: "1760000000", type: "image", image: { id: "mm", mime_type: "image/png" } }),
      "MESSAGE",
      RECEIVED
    )

    expect(m.conversationUpdateMany).toHaveBeenCalledWith({
      where: { id: "conv-1", OR: [{ aiCursorAt: null }, { aiCursorAt: { lt: createdAt } }] },
      data: { aiCursorAt: createdAt },
    })
  })

  it("on redelivery after a failure past the insert, re-enqueues the pending download and redoes the updates", async () => {
    const createdAt = new Date("2026-12-17T23:51:00Z")
    m.messageFindUnique.mockResolvedValue({ id: "old-3", conversationId: "conv-7", createdAt, media: { id: "media-3", status: "PENDING" } })

    await importHistoryItem(
      messagePayload({ from: CLIENT, id: "wamid.M5", timestamp: "1760000000", type: "image", image: { id: "mm", mime_type: "image/png" } }),
      "MESSAGE",
      RECEIVED
    )

    expect(m.messageCreate).not.toHaveBeenCalled()
    expect(m.messageUpdate).not.toHaveBeenCalled()
    expect(m.enqueueMediaDownload).toHaveBeenCalledWith("old-3")
    expect(m.conversationUpdateMany).toHaveBeenCalledWith({
      where: { id: "conv-7", lastMessageAt: { lte: TS } },
      data: { lastMessageAt: TS, lastMessagePreview: "[Imagen]" },
    })
    expect(m.conversationUpdateMany).toHaveBeenCalledWith({
      where: { id: "conv-7", OR: [{ aiCursorAt: null }, { aiCursorAt: { lt: createdAt } }] },
      data: { aiCursorAt: createdAt },
    })
  })

  it("ignores an item with neither phone nor user id", async () => {
    await importHistoryItem(messagePayload({ id: "wamid.M6", timestamp: "1760000000", type: "image", image: { id: "mm" } }), "MESSAGE", RECEIVED)

    expect(m.messageFindUnique).not.toHaveBeenCalled()
    expect(m.messageCreate).not.toHaveBeenCalled()
  })

  it("does nothing for a message already stored with its media (redelivery)", async () => {
    m.messageFindUnique.mockResolvedValue({ id: "old-2", conversationId: "conv-2", createdAt: new Date(0), media: { id: "media-2", status: "STORED" } })

    await importHistoryItem(
      messagePayload({ from: CLIENT, id: "wamid.M3", timestamp: "1760000000", type: "image", image: { id: "x", mime_type: "image/png" } }),
      "MESSAGE",
      RECEIVED
    )

    expect(m.messageCreate).not.toHaveBeenCalled()
    expect(m.messageUpdate).not.toHaveBeenCalled()
    expect(m.enqueueMediaDownload).not.toHaveBeenCalled()
  })
})
