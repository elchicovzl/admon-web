/**
 * Error codes stored on FAILED outbound messages (alongside Meta's numeric codes). Kept free of
 * server imports so the inbox UI can recognise them (for example to ask for confirmation before
 * resending an unconfirmed delivery).
 */
export const SendErrorCode = {
  WINDOW_CLOSED: "WINDOW_CLOSED",
  /** The contact has neither phone nor WhatsApp user id: nothing to address. */
  NO_RECIPIENT: "NO_RECIPIENT",
  STALE_STATE: "STALE_STATE",
  RETRIES_EXHAUSTED: "RETRIES_EXHAUSTED",
  QUEUE_UNAVAILABLE: "QUEUE_UNAVAILABLE",
  INVALID_MESSAGE: "INVALID_MESSAGE",
  /** The stored attachment could not be read back from storage when it was time to send. */
  MEDIA_UNAVAILABLE: "MEDIA_UNAVAILABLE",
  /** Meta may or may not have accepted the message; never resent automatically (at-most-once). */
  UNKNOWN_DELIVERY: "UNKNOWN_DELIVERY",
} as const
