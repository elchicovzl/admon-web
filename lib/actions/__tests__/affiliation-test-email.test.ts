/**
 * The test email sends caller-chosen HTML from the company's verified sender: it only goes to
 * users of the system, never to an outside address (S4).
 */
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { UserRole } from '@prisma/client'

const { prismaMock, authMock, sendMock } = vi.hoisted(() => ({
  prismaMock: { user: { findFirst: vi.fn() } },
  authMock: vi.fn(),
  sendMock: vi.fn(),
}))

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
vi.mock('@/lib/email', () => ({ sendAffiliationCompletedEmail: sendMock }))
vi.mock('@react-email/render', () => ({ render: vi.fn(() => '<html></html>') }))
vi.mock('@/emails/affiliation-completed-email', () => ({ default: vi.fn(() => null) }))
vi.mock('@/lib/notifications/subprocess-returned', () => ({ notifySubProcessReturned: vi.fn() }))

import { sendTestAffiliationEmail } from '../affiliation.actions'

const input = (to: string) => ({ to, subject: 'Afiliación lista', emailBody: '<p>Hola</p>' })

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  authMock.mockResolvedValue({ user: { id: 'u1', role: UserRole.MANAGER }, expires: '2099-01-01' })
  sendMock.mockResolvedValue({})
})

describe('sendTestAffiliationEmail (S4)', () => {
  it('sends to an active user of the system', async () => {
    prismaMock.user.findFirst.mockResolvedValue({ id: 'u2' })

    const r = await sendTestAffiliationEmail(input('Ana@Admon.com '))

    expect(r.success).toBe(true)
    expect(prismaMock.user.findFirst).toHaveBeenCalledWith({
      where: { email: { equals: 'ana@admon.com', mode: 'insensitive' }, isActive: true },
      select: { id: true },
    })
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ to: 'ana@admon.com', subject: '[PRUEBA] Afiliación lista' }))
  })

  it('refuses an address outside the system and sends nothing', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null)

    const r = await sendTestAffiliationEmail(input('victima@gmail.com'))

    expect(r).toEqual({
      success: false,
      error: 'El correo de prueba solo se puede enviar a usuarios activos del sistema',
    })
    expect(sendMock).not.toHaveBeenCalled()
  })
})
