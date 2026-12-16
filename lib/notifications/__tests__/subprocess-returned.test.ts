import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  subProcessFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  userFindMany: vi.fn(),
  createMany: vi.fn(),
  sendReturnedEmail: vi.fn(),
}))

vi.mock('@/lib/db/prisma', () => ({
  default: {
    affiliationSubProcess: { findUnique: m.subProcessFindUnique },
    user: { findUnique: m.userFindUnique, findMany: m.userFindMany },
    processEventNotification: { createMany: m.createMany },
  },
}))
vi.mock('@/lib/email', () => ({ sendSubProcessReturnedEmail: m.sendReturnedEmail }))

import { notifySubProcessReturned } from '../subprocess-returned'

const SUB = 'sub-1'
const AFF = 'aff-1'

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  m.subProcessFindUnique.mockResolvedValue({
    id: SUB,
    type: 'ARL',
    affiliationId: AFF,
    affiliation: { affiliationNumber: 'PROC-00012', createdById: 'creator', client: { fullName: 'Juan Pérez' } },
  })
  m.userFindUnique.mockResolvedValue({ name: 'Laura Manager', email: 'laura@x.co' })
  m.userFindMany.mockResolvedValue([
    { id: 'creator', email: 'creator@x.co', name: 'Creador' },
    { id: 'admin', email: 'admin@x.co', name: 'Admin' },
  ])
  m.createMany.mockResolvedValue({ count: 2 })
  m.sendReturnedEmail.mockResolvedValue(undefined)
})

describe('notifySubProcessReturned', () => {
  it('targets the active affiliation creator and active SUPER_ADMINs, excluding the actor (S2)', async () => {
    await notifySubProcessReturned({ subProcessId: SUB, actorId: 'actor', reason: 'Falta la cédula' })

    expect(m.userFindMany).toHaveBeenCalledWith({
      where: {
        isActive: true,
        id: { not: 'actor' },
        OR: [{ role: 'SUPER_ADMIN' }, { id: 'creator' }],
      },
      select: { id: true, email: true, name: true },
    })
  })

  it('creates one bell notification per recipient with the reason snapshot (S3)', async () => {
    await notifySubProcessReturned({ subProcessId: SUB, actorId: 'actor', reason: 'Falta la cédula' })

    expect(m.createMany).toHaveBeenCalledWith({
      data: [
        { type: 'SUBPROCESS_RETURNED', userId: 'creator', subProcessId: SUB, actorId: 'actor', reason: 'Falta la cédula' },
        { type: 'SUBPROCESS_RETURNED', userId: 'admin', subProcessId: SUB, actorId: 'actor', reason: 'Falta la cédula' },
      ],
    })
  })

  it('emails every recipient with who returned it, the reason and the sub-process link (S3)', async () => {
    await notifySubProcessReturned({ subProcessId: SUB, actorId: 'actor', reason: 'Falta la cédula' })

    expect(m.sendReturnedEmail).toHaveBeenCalledTimes(2)
    expect(m.sendReturnedEmail).toHaveBeenCalledWith({
      to: 'creator@x.co',
      recipientName: 'Creador',
      actorName: 'Laura Manager',
      reason: 'Falta la cédula',
      subProcessLabel: 'ARL',
      clientName: 'Juan Pérez',
      affiliationNumber: 'PROC-00012',
      path: `/dashboard/affiliations/${AFF}/subprocess/${SUB}`,
    })
    expect(m.sendReturnedEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'admin@x.co' }))
  })

  it('does nothing when there is no recipient', async () => {
    m.userFindMany.mockResolvedValue([])
    await notifySubProcessReturned({ subProcessId: SUB, actorId: 'actor', reason: 'x' })
    expect(m.createMany).not.toHaveBeenCalled()
    expect(m.sendReturnedEmail).not.toHaveBeenCalled()
  })

  it('one failing email does not stop the others and never throws (S4)', async () => {
    m.sendReturnedEmail.mockRejectedValueOnce(new Error('Resend down'))
    await expect(
      notifySubProcessReturned({ subProcessId: SUB, actorId: 'actor', reason: 'x' })
    ).resolves.toBeUndefined()
    expect(m.sendReturnedEmail).toHaveBeenCalledTimes(2)
    expect(console.error).toHaveBeenCalled()
  })

  it('never throws when the database fails (S4)', async () => {
    m.createMany.mockRejectedValue(new Error('db down'))
    await expect(
      notifySubProcessReturned({ subProcessId: SUB, actorId: 'actor', reason: 'x' })
    ).resolves.toBeUndefined()
    expect(console.error).toHaveBeenCalled()
  })
})
