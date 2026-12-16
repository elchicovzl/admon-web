import type { MessageStatus, WhatsAppContact } from "@prisma/client"
import prisma from "@/lib/db/prisma"
import { normalizeWaId } from "@/lib/utils/phone"
import { upsertAndMatchContact } from "./contacts"
import { getOrCreateConversation, messagePreview, parseInboundMessage } from "./inbound"
import { statusRank } from "./statuses"
import { asRecord } from "./utils"

/**
 * Coexistence sync webhooks (WhatsApp Business app number connected to the Cloud API).
 *
 * `history` carries up to 180 days of past chats; `smb_app_state_sync` carries the contacts
 * saved on the phone. Both arrive once, after the SUPER_ADMIN requests the sync, and are
 * stored as OTHER webhook events (the splitter does not know their arrays).
 *
 * The history import is deliberately inert: it records what already happened on the phone,
 * so it never runs a state transition, never touches the 24 h window (`lastInboundAt`) or
 * the unread count, never notifies, never schedules an AI turn, never creates a lead and
 * never downloads media. New conversations start HUMAN with a HISTORY_IMPORT audit event.
 */

const HISTORY_STATUS: Record<string, MessageStatus> = {
  SENT: "SENT",
  PENDING: "SENT",
  DELIVERED: "DELIVERED",
  READ: "READ",
  PLAYED: "READ",
  ERROR: "FAILED",
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

async function contactFor(waId: string, seenAt: Date): Promise<WhatsAppContact> {
  // An existing contact is left as is: history must not rewind `lastSeenAt` or its Client link.
  const existing = await prisma.whatsAppContact.findUnique({ where: { waId } })
  return existing ?? upsertAndMatchContact({ waId, seenAt })
}

async function importThread(thread: Record<string, unknown>, businessWaId: string | null, receivedAt: Date): Promise<void> {
  const context = asRecord(thread.context)
  const waId = normalizeWaId(asString(context?.wa_id) ?? asString(thread.id))
  if (!waId) return

  const messages = arrayOf(thread.messages)
    .map((raw) => ({ raw: asRecord(raw), parsed: parseInboundMessage(raw, receivedAt) }))
    .filter((entry): entry is { raw: Record<string, unknown>; parsed: NonNullable<typeof entry.parsed> } => entry.raw !== null && entry.parsed !== null)
    .sort((a, b) => a.parsed.timestamp.getTime() - b.parsed.timestamp.getTime())
  if (messages.length === 0) return

  const oldest = messages[0].parsed
  const newest = messages[messages.length - 1].parsed

  const contact = await contactFor(waId, newest.timestamp)
  const conversation = await getOrCreateConversation(contact, oldest.timestamp, {
    status: "HUMAN",
    event: "HISTORY_IMPORT",
    actor: "SYSTEM",
  })

  const data = messages.map(({ raw, parsed }) => {
    const sender = normalizeWaId(parsed.from)
    const outbound = businessWaId ? sender === businessWaId : sender !== waId
    const status: MessageStatus = outbound
      ? (HISTORY_STATUS[asString(asRecord(raw.history_context)?.status) ?? ""] ?? "SENT")
      : "RECEIVED"
    return {
      conversationId: conversation.id,
      wamid: parsed.wamid,
      direction: outbound ? ("OUT" as const) : ("IN" as const),
      source: outbound ? ("PHONE_APP" as const) : ("CLIENT" as const),
      type: parsed.type,
      text: parsed.text,
      status,
      statusRank: statusRank(status),
      contextWamid: parsed.contextWamid,
      timestamp: parsed.timestamp,
      sentAt: outbound ? parsed.timestamp : null,
    }
  })

  // wamid is unique: a redelivered chunk, or a message that also arrived live, is skipped.
  const { count } = await prisma.whatsAppMessage.createMany({ data, skipDuplicates: true })

  await prisma.conversation.updateMany({
    where: { id: conversation.id, lastMessageAt: { lte: newest.timestamp } },
    data: { lastMessageAt: newest.timestamp, lastMessagePreview: messagePreview(newest) },
  })

  // The AI turn treats IN rows created after `aiCursorAt` as pending. Imported rows are created
  // now, so the cursor moves to now: past chats are never answered by the AI.
  if (count > 0) {
    await prisma.conversation.updateMany({
      where: { id: conversation.id, OR: [{ aiCursorAt: null }, { aiCursorAt: { lt: receivedAt } }] },
      data: { aiCursorAt: receivedAt },
    })
  }
}

/** Imports one `history` webhook chunk (S4). Chunks may arrive in any order; each is idempotent. */
export async function importHistoryChunk(payload: unknown, receivedAt: Date = new Date()): Promise<void> {
  const value = asRecord(asRecord(payload)?.value)
  if (!value) return
  const businessWaId = normalizeWaId(asString(asRecord(value.metadata)?.display_phone_number))

  for (const entry of arrayOf(value.history)) {
    const chunk = asRecord(entry)
    if (!chunk) continue

    const errors = arrayOf(chunk.errors)
    if (errors.length > 0) {
      // 2593109: the business turned history sharing off in the app. Nothing to import.
      console.warn("WhatsApp history sync error", String(asRecord(errors[0])?.code ?? "unknown"))
      continue
    }

    for (const thread of arrayOf(chunk.threads)) {
      const record = asRecord(thread)
      if (record) await importThread(record, businessWaId, receivedAt)
    }
  }
}

/** Applies one `smb_app_state_sync` webhook: phone-book names of the business contacts (S5). */
export async function applyContactSync(payload: unknown): Promise<void> {
  const value = asRecord(asRecord(payload)?.value)
  if (!value) return

  for (const entry of arrayOf(value.state_sync)) {
    const item = asRecord(entry)
    if (!item || item.type !== "contact") continue
    const contact = asRecord(item.contact)
    const waId = normalizeWaId(asString(contact?.phone_number))
    if (!waId) continue

    if (item.action === "remove") {
      await prisma.whatsAppContact.updateMany({ where: { waId }, data: { phoneBookName: null } })
      continue
    }

    const name = (asString(contact?.full_name) ?? asString(contact?.first_name))?.trim()
    if (!name) continue
    await prisma.whatsAppContact.upsert({
      where: { waId },
      create: { waId, phoneBookName: name },
      update: { phoneBookName: name },
    })
  }
}
