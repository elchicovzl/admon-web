import type { MessageStatus, WhatsAppContact } from "@prisma/client"
import prisma from "@/lib/db/prisma"
import { normalizeWaId } from "@/lib/utils/phone"
import { applyClientMatch, resolveContact } from "./contacts"
import { enqueueMediaDownload, getOrCreateConversation, messagePreview, parseInboundMessage } from "./inbound"
import { statusRank } from "./statuses"
import { asRecord, isUniqueViolation } from "./utils"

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
 * never downloads media from threads. New conversations start HUMAN with a HISTORY_IMPORT audit event.
 *
 * The last 14 days of media come separately, as `messages` / `message_echoes` under the same
 * `history` field (`importHistoryItem`): imported just as inertly, but their files are downloaded.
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

async function contactFor(waId: string | null, userId: string | null, seenAt: Date): Promise<WhatsAppContact> {
  // An existing contact is left as is: history must not rewind `lastSeenAt` or its Client link.
  const existing = waId
    ? await prisma.whatsAppContact.findUnique({ where: { waId } })
    : userId
      ? await prisma.whatsAppContact.findUnique({ where: { userId } })
      : null
  return existing ?? resolveContact({ waId, userId, seenAt })
}

async function importThread(thread: Record<string, unknown>, businessWaId: string | null, receivedAt: Date): Promise<void> {
  const context = asRecord(thread.context)
  const waId = normalizeWaId(asString(context?.wa_id) ?? asString(thread.id))
  // A customer with a WhatsApp username may come without phone, identified by its user id (S5).
  const userId = asString(context?.user_id)
  if (!waId && !userId) return

  const messages = arrayOf(thread.messages)
    .map((raw) => ({ raw: asRecord(raw), parsed: parseInboundMessage(raw, receivedAt) }))
    .filter((entry): entry is { raw: Record<string, unknown>; parsed: NonNullable<typeof entry.parsed> } => entry.raw !== null && entry.parsed !== null)
    .sort((a, b) => a.parsed.timestamp.getTime() - b.parsed.timestamp.getTime())
  if (messages.length === 0) return

  const oldest = messages[0].parsed
  const newest = messages[messages.length - 1].parsed

  const contact = await contactFor(waId, userId, newest.timestamp)
  const conversation = await getOrCreateConversation(contact, oldest.timestamp, {
    status: "HUMAN",
    event: "HISTORY_IMPORT",
    actor: "SYSTEM",
  })

  const data = messages.map(({ raw, parsed }) => {
    const sender = parsed.from ? normalizeWaId(parsed.from) : null
    // A customer message may carry only its user id; the business number never does.
    const fromCustomer = (waId !== null && sender === waId) || (parsed.fromUserId !== null && (!userId || parsed.fromUserId === userId))
    const outbound = businessWaId ? sender === businessWaId : !fromCustomer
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
  await prisma.whatsAppMessage.createMany({ data, skipDuplicates: true })

  await prisma.conversation.updateMany({
    where: { id: conversation.id, lastMessageAt: { lte: newest.timestamp } },
    data: { lastMessageAt: newest.timestamp, lastMessagePreview: messagePreview(newest) },
  })

  // The AI turn treats IN rows created after `aiCursorAt` as pending. The cursor moves to the newest
  // `createdAt` of this thread's rows (set by the database at insert, so later than the moment the
  // event was picked up): past chats are never answered by the AI. Read back by wamid, not from
  // the insert count, so a redelivery after a partial failure still moves it. Only forward.
  const inserted = await prisma.whatsAppMessage.aggregate({
    where: { conversationId: conversation.id, wamid: { in: data.map((row) => row.wamid) } },
    _max: { createdAt: true },
  })
  const cursor = inserted._max.createdAt
  if (cursor) {
    await prisma.conversation.updateMany({
      where: { id: conversation.id, OR: [{ aiCursorAt: null }, { aiCursorAt: { lt: cursor } }] },
      data: { aiCursorAt: cursor },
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

const MEDIA_SELECT = { id: true, createdAt: true, media: { select: { id: true } } } as const

/**
 * One media message (MESSAGE) or echo (ECHO) of the `history` field: past media the business
 * already saw on the phone. Stored like a thread message (no transition, unread, 24 h window,
 * notification, lead or AI turn) but with its media, downloaded. The thread import may have stored
 * the same wamid as a placeholder without media: that row gets its real type and media.
 */
export async function importHistoryItem(payload: unknown, kind: "MESSAGE" | "ECHO", receivedAt: Date = new Date()): Promise<void> {
  const raw = asRecord(asRecord(payload)?.item)
  if (!raw) return
  const outbound = kind === "ECHO"
  const waId = normalizeWaId(asString(outbound ? raw.to : raw.from))
  const userId = asString(outbound ? (raw.to_user_id ?? raw.recipient_user_id) : raw.from_user_id)
  if (!waId && !userId) return
  const parsed = parseInboundMessage({ ...raw, from: raw.from ?? waId ?? userId }, receivedAt)
  if (!parsed) return

  const media = parsed.media ? { create: { ...parsed.media, status: "PENDING" as const } } : undefined
  const existing = await prisma.whatsAppMessage.findUnique({
    where: { wamid: parsed.wamid },
    select: { id: true, conversationId: true, createdAt: true, media: { select: { id: true, status: true } } },
  })

  let stored: { id: string; conversationId: string; createdAt: Date | undefined }
  if (existing) {
    if (existing.media) {
      // Redelivery. A previous attempt may have failed after storing the row: re-enqueue a download
      // still pending (singletonKey makes it safe) and redo the forward-only updates below.
      if (existing.media.status === "PENDING") await enqueueMediaDownload(existing.id)
    } else if (media) {
      const completed = await prisma.whatsAppMessage.update({
        where: { id: existing.id },
        data: { type: parsed.type, media },
        select: { id: true, media: { select: { id: true } } },
      })
      await enqueueMediaDownload(completed.id)
    }
    stored = existing
  } else {
    const contact = await contactFor(waId, userId, parsed.timestamp)
    const conversation = await getOrCreateConversation(contact, parsed.timestamp, {
      status: "HUMAN",
      event: "HISTORY_IMPORT",
      actor: "SYSTEM",
    })
    const status: MessageStatus = outbound ? "SENT" : "RECEIVED"

    let created: { id: string; createdAt: Date; media: { id: string } | null }
    try {
      created = await prisma.whatsAppMessage.create({
        data: {
          conversationId: conversation.id,
          wamid: parsed.wamid,
          direction: outbound ? "OUT" : "IN",
          source: outbound ? "PHONE_APP" : "CLIENT",
          type: parsed.type,
          text: parsed.text,
          status,
          statusRank: statusRank(status),
          contextWamid: parsed.contextWamid,
          timestamp: parsed.timestamp,
          sentAt: outbound ? parsed.timestamp : null,
          ...(media ? { media } : {}),
        },
        select: MEDIA_SELECT,
      })
    } catch (error) {
      // A concurrent delivery of the same wamid won: retry so this one completes it or skips.
      if (isUniqueViolation(error)) throw new Error(`History item ${parsed.wamid} stored concurrently; retrying`)
      throw error
    }
    if (created.media) await enqueueMediaDownload(created.id)
    stored = { id: created.id, conversationId: conversation.id, createdAt: created.createdAt }
  }

  // Both updates are forward-only, so a redelivery repeats them safely.
  await prisma.conversation.updateMany({
    where: { id: stored.conversationId, lastMessageAt: { lte: parsed.timestamp } },
    data: { lastMessageAt: parsed.timestamp, lastMessagePreview: messagePreview(parsed) },
  })
  // Past messages are never answered by the AI: move its cursor past this row.
  if (!outbound && stored.createdAt) {
    await prisma.conversation.updateMany({
      where: { id: stored.conversationId, OR: [{ aiCursorAt: null }, { aiCursorAt: { lt: stored.createdAt } }] },
      data: { aiCursorAt: stored.createdAt },
    })
  }
}

/**
 * One phone-book entry. The user id is kept with the phone (S5): a later message from a username
 * customer that hides the phone then resolves to this contact and its Client.
 */
async function storePhoneBookEntry(waId: string | null, userId: string | null, name: string): Promise<void> {
  if (!waId) {
    await prisma.whatsAppContact.upsert({
      where: { userId: userId as string },
      create: { userId: userId as string, phoneBookName: name },
      update: { phoneBookName: name },
    })
    return
  }

  if (userId) {
    // A username customer who wrote first exists only by user id: give it the phone (one contact).
    const byUser = await prisma.whatsAppContact.findUnique({ where: { userId } })
    if (byUser && !byUser.waId && !(await prisma.whatsAppContact.findUnique({ where: { waId } }))) {
      const adopted = await prisma.whatsAppContact.update({ where: { id: byUser.id }, data: { waId, phoneBookName: name } })
      await applyClientMatch(adopted)
      return
    }
  }

  let stored = await prisma.whatsAppContact.upsert({
    where: { waId },
    // Never create with the user id: another contact may already own it (customer changed number).
    create: { waId, phoneBookName: name },
    update: { phoneBookName: name },
  })
  if (userId && !stored.userId) {
    try {
      stored = await prisma.whatsAppContact.update({ where: { id: stored.id }, data: { userId } })
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
    }
  }
  await applyClientMatch(stored)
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
    const userId = asString(contact?.user_id)
    if (!waId && !userId) continue

    if (item.action === "remove") {
      await prisma.whatsAppContact.updateMany({
        where: waId ? { waId } : { userId: userId as string },
        data: { phoneBookName: null },
      })
      continue
    }

    const name = (asString(contact?.full_name) ?? asString(contact?.first_name))?.trim()
    if (!name) continue
    await storePhoneBookEntry(waId, userId, name)
  }
}
