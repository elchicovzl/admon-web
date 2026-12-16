/**
 * updateSubProcessStatus fires the "Devuelto" alerts (bell + email) only when the new status is
 * RETURNED, and the status change succeeds regardless of the alerts (subprocess-returned-alerts S3, S4).
 */
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { AffiliationSubProcessStatus, UserRole } from '@prisma/client'

const { prismaMock, authMock, notifyMock } = vi.hoisted(() => {
  const prismaMock = {
    affiliationSubProcess: { findUnique: vi.fn(), update: vi.fn() },
    affiliationStatusLog: { create: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prismaMock, authMock: vi.fn(), notifyMock: vi.fn() }
})

vi.mock('@/lib/db/prisma', () => ({ default: prismaMock }))
vi.mock('@/lib/auth/auth', () => ({ auth: authMock }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('react', () => ({
  cache: <T extends (...args: unknown[]) => unknown>(fn: T): T => fn,
}))
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn(() => ({})),
  DeleteObjectCommand: vi.fn(),
  GetObjectCommand: vi.fn(),
}))
vi.mock('@/lib/encryption/credentials', () => ({ decryptPassword: vi.fn() }))
vi.mock('@/lib/email', () => ({ sendAffiliationCompletedEmail: vi.fn() }))
vi.mock('@react-email/render', () => ({ render: vi.fn(() => '<html></html>') }))
vi.mock('@/emails/affiliation-completed-email', () => ({ default: vi.fn(() => null) }))
vi.mock('@/lib/notifications/subprocess-returned', () => ({ notifySubProcessReturned: notifyMock }))

import { updateSubProcessStatus } from '../affiliation.actions'

const SUB = 'cjld2cjxh0000qzrmn831i7rn'
const USER_ID = 'manager-1'

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  authMock.mockResolvedValue({ user: { id: USER_ID, role: UserRole.MANAGER }, expires: '2099-01-01' })
  prismaMock.affiliationSubProcess.findUnique.mockResolvedValue({
    id: SUB,
    affiliationId: 'aff-1',
    status: AffiliationSubProcessStatus.IN_PROGRESS,
    affiliation: { processType: 'DEPENDIENTE' },
    beneficiaries: [],
  })
  prismaMock.$transaction.mockImplementation(async (ops: unknown[]) => [{ id: SUB, status: 'X' }, ...ops.slice(1)])
  notifyMock.mockResolvedValue(undefined)
})

describe('updateSubProcessStatus returned alerts', () => {
  it('notifies with the actor and reason when the sub-process is returned', async () => {
    const result = await updateSubProcessStatus({
      subProcessId: SUB,
      status: AffiliationSubProcessStatus.RETURNED,
      reason: 'Falta la cédula',
    })

    expect(result.success).toBe(true)
    expect(notifyMock).toHaveBeenCalledWith({ subProcessId: SUB, actorId: USER_ID, reason: 'Falta la cédula' })
  })

  it('still reports success when the alerts fail after the status was saved (S4)', async () => {
    notifyMock.mockRejectedValue(new Error('boom'))

    const result = await updateSubProcessStatus({
      subProcessId: SUB,
      status: AffiliationSubProcessStatus.RETURNED,
      reason: 'Falta la cédula',
    })

    expect(result.success).toBe(true)
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
  })

  it('does not notify for any other status (previous behavior kept)', async () => {
    const result = await updateSubProcessStatus({
      subProcessId: SUB,
      status: AffiliationSubProcessStatus.IN_REVIEW,
    })

    expect(result.success).toBe(true)
    expect(notifyMock).not.toHaveBeenCalled()
  })

  it('does not notify when the returned status is rejected for missing reason', async () => {
    const result = await updateSubProcessStatus({
      subProcessId: SUB,
      status: AffiliationSubProcessStatus.RETURNED,
    })

    expect(result).toEqual({ success: false, error: 'Debe proporcionar una razón al devolver el sub-proceso' })
    expect(notifyMock).not.toHaveBeenCalled()
  })
})
