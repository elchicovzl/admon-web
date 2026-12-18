import type { IdentificationType, LeadSource, LeadStatus } from '@prisma/client'

/** A lead as the leads page shows it. Dates are ISO strings so the shape crosses the server boundary. */
export interface LeadListItem {
  id: string
  status: LeadStatus
  source: LeadSource
  phoneE164: string
  /** WhatsApp profile name captured on first contact. */
  displayName: string | null
  fullName: string | null
  identificationType: IdentificationType | null
  identificationNumber: string | null
  email: string | null
  notes: string | null
  conversationId: string | null
  convertedClient: { id: string; fullName: string } | null
  /**
   * Existing client this lead may belong to, by an identification number in the phone-book name
   * or in the lead's data. Only a suggestion: a manager confirms it (`convertLead`). Null when none
   * or when the lead is already converted.
   */
  clientSuggestion: LeadClientSuggestion | null
  createdAt: string
  updatedAt: string
}

export interface LeadClientSuggestion {
  id: string
  fullName: string
  identificationNumber: string
  source: 'PHONE_BOOK' | 'LEAD_DATA'
}

export interface LeadListPage {
  items: LeadListItem[]
  /** Pass back as `cursor` for the next page; null when exhausted. */
  nextCursor: string | null
}
