import { type Conversation, type ConversationActor, type MessageType, type WhatsAppContact } from "@prisma/client"
import prisma from "@/lib/db/prisma"
import { getBoss } from "@/lib/queue/boss"
import { QUEUES } from "@/lib/queue/queues"
import { getNotifyPort } from "@/lib/notifications/port"
import { scheduleAiTurnFor } from "./ai-turn-port"
import { ensureLead, resolveContact } from "./contacts"
import { transition } from "./state-machine"
import { applyTransition, isAiEnabledForContact } from "./transitions"
import { asRecord, isUniqueViolation, parseTimestamp } from "./utils"

export interface ParsedInboundMessage {
  wamid: string
  /** Sender phone. Null when the customer has a WhatsApp username and Meta hides the phone. */
  from: string | null
  /** Business-scoped user id ("CO.1234…"); Meta sends it always, and alone when the phone is hidden. */
  fromUserId: string | null
  timestamp: Date
  type: MessageType
  text: string | null
  contextWamid: string | null
  media: { metaMediaId: string; mimeType: string; sha256: string | null; fileName: string | null } | null
}

const PREVIEW_MAX = 80

/** Placeholders shown in the inbox list for messages with no text (UI copy, Spanish). */
const PREVIEW_PLACEHOLDER: Partial<Record<MessageType, string>> = {
  IMAGE: "[Imagen]",
  AUDIO: "[Audio]",
  DOCUMENT: "[Documento]",
  VIDEO: "[Video]",
  STICKER: "[Sticker]",
  LOCATION: "[Ubicación]",
  CONTACTS: "[Contacto]",
  REACTION: "[Reacción]",
  INTERACTIVE: "[Respuesta]",
  UNSUPPORTED: "[Mensaje no compatible]",
}

/** Types Meta delivers as downloadable media: a WhatsAppMedia row is created for each. */
const MEDIA_TYPES = new Set(["image", "audio", "document", "video", "sticker"])

const KNOWN_TYPES: Record<string, MessageType> = {
  text: "TEXT",
  image: "IMAGE",
  audio: "AUDIO",
  document: "DOCUMENT",
  video: "VIDEO",
  sticker: "STICKER",
  location: "LOCATION",
  contacts: "CONTACTS",
  interactive: "INTERACTIVE",
  reaction: "REACTION",
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

/**
 * Turns Meta's message object into our shape. Pure. Unknown types become UNSUPPORTED so
 * a new Meta message type is stored with a placeholder instead of crashing (WC-6, S-WC-13).
 * Returns null only when the item has no id or sender, which cannot be stored.
 */
export function parseInboundMessage(item: unknown, receivedAt: Date = new Date()): ParsedInboundMessage | null {
  const raw = asRecord(item)
  const wamid = asString(raw?.id)
  const from = asString(raw?.from)
  const fromUserId = asString(raw?.from_user_id)
  if (!raw || !wamid || (!from && !fromUserId)) return null

  const metaType = asString(raw.type) ?? "unsupported"
  const type = KNOWN_TYPES[metaType] ?? "UNSUPPORTED"
  const body = asRecord(raw[metaType])

  let text: string | null = null
  if (type === "TEXT") text = asString(body?.body)
  else if (type === "REACTION") text = asString(body?.emoji)
  else if (type === "INTERACTIVE") {
    text = asString(asRecord(body?.button_reply)?.title) ?? asString(asRecord(body?.list_reply)?.title)
  } else if (MEDIA_TYPES.has(metaType)) text = asString(body?.caption)

  const metaMediaId = MEDIA_TYPES.has(metaType) ? asString(body?.id) : null
  const media = metaMediaId
    ? {
        metaMediaId,
        mimeType: asString(body?.mime_type) ?? "application/octet-stream",
        sha256: asString(body?.sha256),
        fileName: asString(body?.filename),
      }
    : null

  return {
    wamid,
    from,
    fromUserId,
    timestamp: parseTimestamp(raw.timestamp, receivedAt),
    type,
    text,
    contextWamid: asString(asRecord(raw.context)?.id) ?? asString(body?.message_id),
    media,
  }
}

export function messagePreview(message: Pick<ParsedInboundMessage, "type" | "text">): string {
  const text = message.text?.replace(/\s+/g, " ").trim()
  if (text) return text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX - 1)}…` : text
  return PREVIEW_PLACEHOLDER[message.type] ?? ""
}

/** The `contacts[]` entry of the sender, matched by phone or by user id. */
function senderContact(contacts: unknown, from: string | null, userId: string | null): Record<string, unknown> | null {
  if (!Array.isArray(contacts)) return null
  for (const entry of contacts) {
    const contact = asRecord(entry)
    if (!contact) continue
    if ((from && asString(contact.wa_id) === from) || (userId && asString(contact.user_id) === userId)) return contact
  }
  return null
}

export interface ConversationOrigin {
  /** Initial state; defaults to the state machine's first-contact rule (CH-1). */
  status?: "AI" | "HUMAN"
  event?: string
  actor?: ConversationActor
}

/**
 * One conversation per contact. A concurrent first contact that loses the race re-reads (D4.6).
 * Echo-created conversations pass their own origin (HUMAN, PHONE_APP): a person already wrote first.
 */
export async function getOrCreateConversation(
  contact: WhatsAppContact,
  firstMessageAt: Date,
  origin: ConversationOrigin = {}
): Promise<Conversation> {
  const existing = await prisma.conversation.findUnique({ where: { contactId: contact.id } })
  if (existing) return existing

  // First contact is the (none) -> AI|HUMAN row of the state machine (CH-1).
  let status = origin.status
  let auditEvent = origin.event
  if (!status || !auditEvent) {
    const first = transition(null, "INBOUND", { aiEffective: await isAiEnabledForContact(contact.waId) })
    if (!first.ok) throw new Error(first.message)
    status ??= first.to as "AI" | "HUMAN"
    auditEvent ??= first.auditEvent
  }
  try {
    return await prisma.conversation.create({
      data: {
        contactId: contact.id,
        status,
        lastMessageAt: firstMessageAt,
        events: {
          create: {
            fromStatus: null,
            toStatus: status,
            event: auditEvent,
            actor: origin.actor ?? "CLIENT",
          },
        },
      },
    })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    const winner = await prisma.conversation.findUnique({ where: { contactId: contact.id } })
    if (!winner) throw error
    return winner
  }
}

/** Queues the media download. Throws on failure so the event retries; singletonKey makes a retry safe. */
export async function enqueueMediaDownload(messageId: string): Promise<void> {
  const boss = await getBoss()
  await boss.send(QUEUES.MEDIA_DOWNLOAD, { messageId }, { singletonKey: messageId })
}

/**
 * Persists one inbound message and everything that hangs off it (WC-6, CH-1, CH-11):
 * contact upsert and Client match, the contact's single conversation (created, or reopened
 * if CLOSED), the message with its media row, and the conversation counters. A wamid that is
 * already stored is skipped (WC-4) but its follow-up steps still run, so a retry after a
 * partial failure completes the work instead of losing it. Lead creation comes last and
 * never blocks message persistence (LD-2).
 */
export async function processInboundMessage(payload: unknown, receivedAt: Date = new Date()): Promise<void> {
  const context = asRecord(payload)
  const message = parseInboundMessage(context?.item, receivedAt)
  if (!message) {
    console.warn("[whatsapp] inbound item has no id or sender; skipped")
    return
  }

  const profile = asRecord(senderContact(context?.contacts, message.from, message.fromUserId)?.profile)
  const contact = await resolveContact({
    waId: message.from,
    userId: message.fromUserId,
    profileName: asString(profile?.name),
    username: asString(profile?.username),
    seenAt: message.timestamp,
  })
  const conversation = await getOrCreateConversation(contact, message.timestamp)

  let stored = await findStoredMessage(message.wamid)
  let notifyActivity = false
  let scheduleAiTurn = false
  if (!stored) {
    try {
      const persisted = await persistMessage(conversation, message, contact.waId)
      stored = persisted
      notifyActivity = persisted.notifyActivity
      scheduleAiTurn = persisted.scheduleAiTurn
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      stored = await findStoredMessage(message.wamid) // concurrent duplicate delivery (WC-4)
      if (!stored) throw error
    }
  }

  // A client wrote to an ESCALATED conversation: staff get one activity notice (S-CH-6). It is
  // best effort and runs after the commit; the real port dedups per user and conversation (PR4.1).
  if (notifyActivity) {
    try {
      await getNotifyPort().notify({ type: "NEW_ACTIVITY_ON_ESCALATED", conversationId: conversation.id })
    } catch {
      console.error("[whatsapp] activity notification failed; message was stored")
    }
  }

  if (stored.media?.status === "PENDING") await enqueueMediaDownload(stored.id)

  // The AI answers an AI conversation (AI-1). Best effort after the commit: a missed turn leaves
  // the message unanswered in the inbox for staff, never lost. The turn itself re-checks every
  // kill switch, debounces the burst and answers everything pending since its cursor.
  if (scheduleAiTurn) {
    try {
      await scheduleAiTurnFor(conversation.id)
    } catch {
      console.error("[whatsapp] scheduling the AI turn failed; message was stored")
    }
  }

  // Leads need a phone number: a username customer without phone stays as an inbox contact.
  if (contact.matchStatus === "UNMATCHED" && contact.waId) {
    try {
      await ensureLead(contact, conversation.id)
    } catch {
      console.error("[whatsapp] lead creation failed; message was stored")
    }
  }
}

function findStoredMessage(wamid: string) {
  return prisma.whatsAppMessage.findUnique({
    where: { wamid },
    select: { id: true, media: { select: { status: true } } },
  })
}

async function persistMessage(conversation: Conversation, message: ParsedInboundMessage, waId: string | null) {
  const ts = message.timestamp
  // Resolved before the transaction opens: reading it inside would take a second pooled
  // connection per inbound message while the transaction holds the first. In AI test mode only
  // the listed numbers are eligible.
  const globalAi = await isAiEnabledForContact(waId)
  return prisma.$transaction(async (tx) => {
    // INBOUND is a real transition: a CLOSED conversation reopens (CH-2, CH-11) inside this
    // transaction, so the reopen and the message it carries commit together or not at all.
    const moved = await applyTransition({ conversationId: conversation.id, event: "INBOUND", actor: "CLIENT" }, { db: tx, globalAi })
    if (!moved.ok) throw new Error(`inbound transition failed: ${moved.code}`)

    const created = await tx.whatsAppMessage.create({
      data: {
        conversationId: conversation.id,
        wamid: message.wamid,
        direction: "IN",
        source: "CLIENT",
        type: message.type,
        text: message.text,
        status: "RECEIVED",
        statusRank: 0,
        contextWamid: message.contextWamid,
        timestamp: ts,
        ...(message.media
          ? {
              media: {
                create: {
                  metaMediaId: message.media.metaMediaId,
                  mimeType: message.media.mimeType,
                  sha256: message.media.sha256,
                  fileName: message.media.fileName,
                  status: "PENDING",
                },
              },
            }
          : {}),
      },
      select: { id: true, createdAt: true, media: { select: { status: true } } },
    })

    // A reopen into AI answers only from this message on: what came before was handled (or left)
    // by staff while the conversation was closed, and must never be replayed by the AI turn.
    if (moved.changed && moved.from === "CLOSED" && moved.to === "AI") {
      await tx.conversation.update({
        where: { id: conversation.id },
        data: { aiCursorAt: new Date(created.createdAt.getTime() - 1) },
      })
    }

    // Counters. Timestamps only move forward so a late-processed older message cannot
    // shrink the 24 h window (lastInboundAt) or replace a newer preview.
    await tx.conversation.update({ where: { id: conversation.id }, data: { unreadCount: { increment: 1 } } })
    await tx.conversation.updateMany({
      where: { id: conversation.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: ts } }] },
      data: { lastInboundAt: ts },
    })
    await tx.conversation.updateMany({
      where: { id: conversation.id, lastMessageAt: { lte: ts } },
      data: { lastMessageAt: ts, lastMessagePreview: messagePreview(message) },
    })

    return { id: created.id, media: created.media, notifyActivity: moved.notifyActivity, scheduleAiTurn: moved.scheduleAiTurn }
  })
}
