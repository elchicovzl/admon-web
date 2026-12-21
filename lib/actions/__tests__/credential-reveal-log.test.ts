/**
 * Revealing a client's portal password is recorded: who, which credential, when (S5).
 * No record, no password: a reveal that cannot be audited is refused.
 */
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { UserRole } from '@prisma/client'

const { prismaMock, authMock, decryptMock } = vi.hoisted(() => ({
  prismaMock: {
    clientCredential: { findUnique: vi.fn() },
    credentialAccessLog: { create: vi.fn() },
  },
  authMock: vi.fn(),
  decryptMock: vi.fn(),
}))

vi.mock('@/lib/db/prisma', () => ({ default: prismaMock }))
vi.mock('@/lib/auth/auth', () => ({ auth: authMock }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/encryption/credentials', () => ({ encryptPassword: vi.fn(), decryptPassword: decryptMock }))

import { revealCredentialPassword } from '../credential.actions'

const CRED = 'cjld2cjxh0000qzrmn831i7rn'

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  authMock.mockResolvedValue({ user: { id: 'u1', role: UserRole.MANAGER }, expires: '2099-01-01' })
  prismaMock.clientCredential.findUnique.mockResolvedValue({
    id: CRED,
    clientId: 'client-1',
    administratorName: 'Sura EPS',
    administratorType: 'EPS',
    username: 'ana',
    encryptedPassword: 'enc',
    portalUrl: null,
    notes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    createdBy: { id: 'u9', name: 'X', email: 'x@admon.com' },
  })
  decryptMock.mockReturnValue('secreto')
  prismaMock.credentialAccessLog.create.mockResolvedValue({})
})

describe('revealCredentialPassword: access log (S5)', () => {
  it('records who revealed which credential before returning the password', async () => {
    const r = await revealCredentialPassword(CRED)

    expect(r.success).toBe(true)
    expect(r.data?.password).toBe('secreto')
    expect(prismaMock.credentialAccessLog.create).toHaveBeenCalledWith({
      data: { credentialId: CRED, clientId: 'client-1', administratorName: 'Sura EPS', userId: 'u1' },
    })
  })

  it('refuses to reveal when the access cannot be recorded', async () => {
    prismaMock.credentialAccessLog.create.mockRejectedValue(new Error('db down'))

    const r = await revealCredentialPassword(CRED)

    expect(r).toEqual({ success: false, error: 'No se pudo registrar el acceso. La contraseña no se mostró; intente de nuevo.' })
  })
})
