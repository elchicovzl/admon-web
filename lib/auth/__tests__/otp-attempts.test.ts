/**
 * Límite de intentos del código de acceso (S3) y superficie pública de auth.actions (S2).
 *
 * Sin límite, un código de 6 dígitos que vive 5 minutos se puede adivinar en horas probando en
 * paralelo. Cada intento se descuenta ANTES de comparar y de forma atómica en la base, así que
 * ni siquiera intentos simultáneos superan el máximo.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const EMAIL = 'admin@admon.com'
const CODIGO = '482913'
const HASH = `hash:${CODIGO}`

const { prismaMock, signInMock, verifyOtpHashMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    verificationToken: {
      findFirst: vi.fn(),
      delete: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  signInMock: vi.fn(),
  verifyOtpHashMock: vi.fn(),
}))

vi.mock('@/lib/db/prisma', () => ({ default: prismaMock }))
vi.mock('@/lib/auth/auth', () => ({ signIn: signInMock, signOut: vi.fn(), auth: vi.fn() }))
vi.mock('@/lib/utils/otp', () => ({
  generateOtpCode: vi.fn(() => CODIGO),
  hashOtp: vi.fn(async (c: string) => `hash:${c}`),
  verifyOtp: verifyOtpHashMock,
  checkRateLimit: vi.fn(),
  cleanupExpiredTokens: vi.fn(),
}))
vi.mock('@/lib/email', () => ({ sendOtpEmail: vi.fn(), sendLoginSuccessEmail: vi.fn() }))

import * as authActions from '@/lib/actions/auth.actions'
import { OTP_MAX_ATTEMPTS } from '@/lib/utils/otp-attempts'

const { verifyOtp } = authActions

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  prismaMock.user.findUnique.mockResolvedValue({ id: 'u1', email: EMAIL, isActive: true })
  prismaMock.verificationToken.findFirst.mockResolvedValue({
    identifier: EMAIL,
    token: HASH,
    expires: new Date(Date.now() + 300_000),
    attempts: 0,
  })
  prismaMock.verificationToken.updateMany.mockResolvedValue({ count: 1 })
  prismaMock.verificationToken.delete.mockResolvedValue({})
  prismaMock.verificationToken.deleteMany.mockResolvedValue({ count: 1 })
  prismaMock.verificationToken.create.mockResolvedValue({})
  verifyOtpHashMock.mockResolvedValue(false)
})

describe('verifyOtp — límite de intentos (S3)', () => {
  it('permite 5 intentos por código', () => {
    expect(OTP_MAX_ATTEMPTS).toBe(5)
  })

  it('descuenta el intento en la base, de forma atómica, antes de comparar el código', async () => {
    await verifyOtp({ email: EMAIL, code: '000000' })

    expect(prismaMock.verificationToken.updateMany).toHaveBeenCalledWith({
      where: { identifier: EMAIL, token: HASH, attempts: { lt: OTP_MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    })
    const orden = [
      prismaMock.verificationToken.updateMany.mock.invocationCallOrder[0],
      verifyOtpHashMock.mock.invocationCallOrder[0],
    ]
    expect(orden[0]).toBeLessThan(orden[1])
  })

  it('con los intentos agotados no compara el código, lo invalida y pide uno nuevo', async () => {
    prismaMock.verificationToken.updateMany.mockResolvedValue({ count: 0 })
    verifyOtpHashMock.mockResolvedValue(true) // aun con el código correcto

    const resultado = await verifyOtp({ email: EMAIL, code: CODIGO })

    expect(resultado).toEqual({ success: false, error: 'Demasiados intentos. Solicita un código nuevo' })
    expect(verifyOtpHashMock).not.toHaveBeenCalled()
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledWith({ where: { identifier: EMAIL, token: HASH } })
    expect(signInMock).not.toHaveBeenCalled()
  })

  it('el intento fallido que agota el máximo invalida el código, decidido en la base (no con un valor leído antes)', async () => {
    prismaMock.verificationToken.deleteMany.mockResolvedValue({ count: 1 })

    const resultado = await verifyOtp({ email: EMAIL, code: '000000' })

    expect(resultado).toEqual({ success: false, error: 'Demasiados intentos. Solicita un código nuevo' })
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledWith({
      where: { identifier: EMAIL, token: HASH, attempts: { gte: OTP_MAX_ATTEMPTS } },
    })
  })

  it('un intento fallido con intentos disponibles sigue diciendo "Código inválido" y conserva el código', async () => {
    prismaMock.verificationToken.deleteMany.mockResolvedValue({ count: 0 })

    const resultado = await verifyOtp({ email: EMAIL, code: '000000' })

    expect(resultado).toEqual({ success: false, error: 'Código inválido' })
    // Only an exhausted code may be removed: the delete is always guarded by the attempt count.
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledTimes(1)
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledWith({
      where: { identifier: EMAIL, token: HASH, attempts: { gte: OTP_MAX_ATTEMPTS } },
    })
  })

  it('el código correcto dentro del límite sigue entrando', async () => {
    verifyOtpHashMock.mockResolvedValue(true)

    const resultado = await verifyOtp({ email: EMAIL, code: CODIGO })

    expect(resultado.success).toBe(true)
    expect(signInMock).toHaveBeenCalled()
  })
})

describe('auth.actions — superficie pública (S2)', () => {
  it('solo expone las acciones de login previstas; nunca un alta de usuarios sin sesión', () => {
    expect(Object.keys(authActions).sort()).toEqual(['getSession', 'logout', 'requestOtp', 'resendOtp', 'verifyOtp'])
  })
})

describe('logs de login sin datos personales (S6)', () => {
  it('ningún log de pedir, reenviar o verificar el código incluye el email', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await authActions.requestOtp({ email: EMAIL })
    await authActions.resendOtp({ email: EMAIL })
    await verifyOtp({ email: EMAIL, code: '000000' })
    prismaMock.user.findUnique.mockResolvedValue(null)
    await verifyOtp({ email: EMAIL, code: '000000' })
    prismaMock.user.findUnique.mockResolvedValue({ id: 'u1', email: EMAIL, isActive: true })
    prismaMock.verificationToken.findFirst.mockResolvedValue(null)
    await verifyOtp({ email: EMAIL, code: '000000' })
    prismaMock.verificationToken.findFirst.mockResolvedValue({ identifier: EMAIL, token: HASH, expires: new Date(Date.now() + 300_000), attempts: 0 })
    verifyOtpHashMock.mockResolvedValue(true)
    await verifyOtp({ email: EMAIL, code: CODIGO })

    const printed = JSON.stringify([...log.mock.calls, ...error.mock.calls])
    expect(printed).not.toContain(EMAIL)
  })
})
