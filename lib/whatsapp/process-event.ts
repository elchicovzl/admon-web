import { applyContactSync, importHistoryChunk, importHistoryItem } from "./coexistence-import"
import { processEcho } from "./echoes"
import { processInboundMessage } from "./inbound"
import type { ProcessOutcome, StoredWebhookEvent } from "./event-worker"
import { parseMetaStatus, recordAndApplyStatus } from "./statuses"
import { asRecord, parseTimestamp } from "./utils"


async function processStatus(payload: unknown, receivedAt: Date): Promise<void> {
  const item = asRecord(asRecord(payload)?.item)
  const wamid = typeof item?.id === "string" ? item.id : null
  const status = typeof item?.status === "string" ? parseMetaStatus(item.status) : null
  if (!item || !wamid || !status) return // untracked status (e.g. "deleted"): nothing to apply

  const error = Array.isArray(item.errors) ? asRecord(item.errors[0]) : null
  await recordAndApplyStatus({
    wamid,
    status,
    timestamp: parseTimestamp(item.timestamp, receivedAt),
    errorCode: error?.code != null ? String(error.code) : null,
    errorTitle: typeof error?.title === "string" ? error.title : null,
  })
}

/**
 * OTHER items are whole changes the splitter does not break up. The Coexistence syncs are among
 * them: `history` (past chats) and `smb_app_state_sync` (phone contacts). Anything else, such as
 * `account_update`, has nothing to process.
 */
async function processOther(payload: unknown, receivedAt: Date): Promise<void> {
  const field = asRecord(payload)?.field
  if (field === "history") return importHistoryChunk(payload, receivedAt)
  if (field === "smb_app_state_sync") return applyContactSync(payload)
}

/**
 * Dispatches one stored webhook item by kind. Plugged into `wa.event.process` through
 * `setEventProcessor`. Throwing leaves the raw event intact for retry (S-WC-9).
 * ECHO is reconciled against our own sends (`echoes.ts`); OTHER goes to `processOther`.
 */
export async function processWebhookEvent(
  event: StoredWebhookEvent,
  receivedAt: Date = new Date()
): Promise<ProcessOutcome> {
  // Coexistence history media arrive as messages/echoes under field `history`: past, never live.
  if ((event.kind === "MESSAGE" || event.kind === "ECHO") && asRecord(event.payload)?.field === "history") {
    return importHistoryItem(event.payload, event.kind, receivedAt)
  }
  switch (event.kind) {
    case "MESSAGE":
      return processInboundMessage(event.payload, receivedAt)
    case "STATUS":
      return processStatus(event.payload, receivedAt)
    case "ECHO":
      await processEcho(event.payload, { eventId: event.id, receivedAt })
      return
    default:
      return processOther(event.payload, receivedAt)
  }
}
