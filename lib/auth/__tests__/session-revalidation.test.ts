/**
 * La sesión es un JWT que dura 30 días. Sin revalidar, un usuario desactivado o degradado seguía
 * entrando con su rol viejo en todas las acciones y rutas que solo leen la sesión (S4).
 * En el runtime de Node cada lectura de la sesión consulta la base; en el middleware (edge, sin
 * Prisma) se conserva la copia perezosa, que solo sirve para el gate barato de navegación.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UserRole } from '@prisma/client'

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { user: { findUnique: vi.fn() } } }))
vi.mock('@/lib/db/prisma', () => ({ default: prismaMock }))

import { authConfig } from '../auth.config'

type JwtArgs = Parameters<NonNullable<typeof authConfig.callbacks.jwt>>[0]
const jwt = (args: Partial<JwtArgs>) => authConfig.callbacks.jwt(args as JwtArgs)

const TOKEN = {
  id: 'u1',
  role: UserRole.SUPER_ADMIN,
  email: 'admin@admon.com',
  name: 'Admin',
  picture: null,
  canAccessControl: true,
  canAccessWhatsApp: true,
}
const FRESH = {
  name: 'Admin',
  email: 'admin@admon.com',
  image: null,
  role: UserRole.SUPER_ADMIN,
  isActive: true,
  canAccessControl: true,
  canAccessWhatsApp: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.user.findUnique.mockResolvedValue(FRESH)
})
afterEach(() => vi.unstubAllEnvs())

describe('jwt callback: revalidación contra la base (S4)', () => {
  it('invalida la sesión de un usuario desactivado', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...FRESH, isActive: false })

    await expect(jwt({ token: { ...TOKEN } })).resolves.toBeNull()
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u1' } }))
  })

  it('invalida la sesión de un usuario borrado', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null)

    await expect(jwt({ token: { ...TOKEN } })).resolves.toBeNull()
  })

  it('aplica el rol y los permisos actuales: un SUPER_ADMIN degradado queda como MANAGER', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...FRESH, role: UserRole.MANAGER, canAccessControl: false })

    const token = await jwt({ token: { ...TOKEN } })

    expect(token).toMatchObject({ role: UserRole.MANAGER, canAccessControl: false, canAccessWhatsApp: true })
  })

  it('en el middleware (edge, sin Prisma) no consulta la base y conserva el token', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge')

    await expect(jwt({ token: { ...TOKEN } })).resolves.toMatchObject({ role: UserRole.SUPER_ADMIN })
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
  })

  it('al iniciar sesión toma los datos del usuario recién autenticado', async () => {
    const user = { id: 'u2', role: UserRole.MANAGER, email: 'm@admon.com', name: 'M', image: null, canAccessControl: false, canAccessWhatsApp: false }

    const token = await jwt({ token: {}, user: user as never })

    expect(token).toMatchObject({ id: 'u2', role: UserRole.MANAGER })
  })
})
