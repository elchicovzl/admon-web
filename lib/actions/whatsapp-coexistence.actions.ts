'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import type { ActionResponse } from '@/lib/types/auth.types'
import { requireWhatsAppSuperAdmin } from '@/lib/whatsapp/access'
import {
  CoexistenceError,
  completeCoexistenceSignup,
  getCoexistenceState,
  requestCoexistenceSync,
  type CoexistenceState,
} from '@/lib/whatsapp/coexistence-onboarding'

/**
 * Configuración → WhatsApp → "Conectar número actual (Coexistence)". SUPER_ADMIN only: the
 * role is re-read from the database on every call (requireWhatsAppSuperAdmin).
 */

const metaId = z.string().trim().regex(/^\d{1,30}$/, 'Identificador de Meta inválido')

const completeSchema = z.object({
  code: z.string().trim().min(1, 'Falta el código de conexión').max(2048),
  wabaId: metaId,
  phoneNumberId: metaId.optional(),
  businessId: metaId.optional(),
})

const syncSchema = z.object({ kind: z.enum(['contacts', 'history']) })

export type CompleteCoexistenceOnboardingInput = z.infer<typeof completeSchema>
export type RequestCoexistenceDataSyncInput = z.infer<typeof syncSchema>

function failure(action: string, error: unknown, fallback: string): { success: false; error: string } {
  if (error instanceof CoexistenceError) return { success: false, error: error.message }
  console.error(`${action} failed`, error instanceof Error ? error.name : 'unknown')
  return { success: false, error: fallback }
}

export async function getCoexistenceOnboarding(): Promise<ActionResponse<CoexistenceState>> {
  const authCheck = await requireWhatsAppSuperAdmin()
  if (!authCheck.authorized) return { success: false, error: authCheck.error }
  try {
    return { success: true, data: await getCoexistenceState() }
  } catch (error) {
    return failure('getCoexistenceOnboarding', error, 'No se pudo leer el estado de la conexión')
  }
}

export async function completeCoexistenceOnboarding(
  input: CompleteCoexistenceOnboardingInput
): Promise<ActionResponse<{ wabaId: string; phoneNumberId: string; displayPhoneNumber: string | null }>> {
  const authCheck = await requireWhatsAppSuperAdmin()
  if (!authCheck.authorized) return { success: false, error: authCheck.error }

  const parsed = completeSchema.safeParse(input)
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? 'Datos inválidos' }

  try {
    const data = await completeCoexistenceSignup({ ...parsed.data, userId: authCheck.userId })
    revalidatePath('/dashboard/settings')
    return { success: true, data }
  } catch (error) {
    return failure('completeCoexistenceOnboarding', error, 'No se pudo completar la conexión del número')
  }
}

export async function requestCoexistenceDataSync(
  input: RequestCoexistenceDataSyncInput
): Promise<ActionResponse<{ requestId: string | null }>> {
  const authCheck = await requireWhatsAppSuperAdmin()
  if (!authCheck.authorized) return { success: false, error: authCheck.error }

  const parsed = syncSchema.safeParse(input)
  if (!parsed.success) return { success: false, error: 'Tipo de sincronización inválido' }

  try {
    const data = await requestCoexistenceSync(parsed.data.kind)
    revalidatePath('/dashboard/settings')
    return { success: true, data }
  } catch (error) {
    return failure('requestCoexistenceDataSync', error, 'No se pudo solicitar la sincronización')
  }
}
