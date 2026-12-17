import { Prisma } from "@prisma/client"
import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
  update: vi.fn(),
  findMany: vi.fn(),
  leadFindUnique: vi.fn(),
  leadCreate: vi.fn(),
}))
vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: m.queryRaw,
    whatsAppContact: { findUnique: m.findUnique, upsert: m.upsert, update: m.update, findMany: m.findMany },
    lead: { findUnique: m.leadFindUnique, create: m.leadCreate },
  },
}))
vi.mock("@/lib/notifications/port", () => ({ getNotifyPort: () => ({ notify: vi.fn() }) }))

import { ensureLead, recoverMissingLeads, resolveContact } from "../contacts"

const SEEN = new Date("2026-12-17T23:08:00Z")
const PHONE = "573001234567"
const USER = "CO.17170412345"
const base = { clientId: null, matchStatus: "UNMATCHED", matchLocked: false, profileName: null, username: null }

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
  m.queryRaw.mockResolvedValue([]) // no Client with that phone
  m.findUnique.mockResolvedValue(null)
})

describe("resolveContact (username contacts, S2)", () => {
  it("creates a user-id-only contact without phone, client matching or a fake waId", async () => {
    m.upsert.mockResolvedValue({ ...base, id: "u1", waId: null, userId: USER })

    const contact = await resolveContact({ waId: null, userId: USER, profileName: "Miguel", username: "miguelv", seenAt: SEEN })

    expect(m.upsert).toHaveBeenCalledWith({
      where: { userId: USER },
      create: { userId: USER, profileName: "Miguel", username: "miguelv", lastSeenAt: SEEN },
      update: { profileName: "Miguel", username: "miguelv", lastSeenAt: SEEN },
    })
    expect(m.queryRaw).not.toHaveBeenCalled()
    expect(contact.waId).toBeNull()
  })

  it("matches a user-id contact against Clients when the phone is already known (contact sync)", async () => {
    m.upsert.mockResolvedValue({ ...base, id: "u1", waId: PHONE, userId: USER })
    m.queryRaw.mockResolvedValue([{ id: "client-1" }])
    m.update.mockResolvedValue({ ...base, id: "u1", waId: PHONE, userId: USER, clientId: "client-1", matchStatus: "MATCHED" })

    const contact = await resolveContact({ userId: USER, seenAt: SEEN })

    expect(contact.clientId).toBe("client-1")
  })

  it("adds the phone to an existing user-id-only contact instead of creating a second one", async () => {
    m.findUnique
      .mockResolvedValueOnce({ ...base, id: "u1", waId: null, userId: USER }) // by userId
      .mockResolvedValueOnce(null) // by phone
    m.update.mockResolvedValue({ ...base, id: "u1", waId: PHONE, userId: USER })

    const contact = await resolveContact({ waId: PHONE, userId: USER, profileName: "Ana", seenAt: SEEN })

    expect(m.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { waId: PHONE, profileName: "Ana", lastSeenAt: SEEN },
    })
    expect(m.upsert).not.toHaveBeenCalled()
    expect(contact.id).toBe("u1")
  })

  it("keeps the username on a phone contact too (R3)", async () => {
    m.upsert.mockResolvedValue({ ...base, id: "p1", waId: PHONE, userId: USER, username: null })
    m.update.mockResolvedValue({ ...base, id: "p1", waId: PHONE, userId: USER, username: "miguelv" })

    await resolveContact({ waId: PHONE, userId: USER, username: "miguelv", seenAt: SEEN })

    expect(m.update).toHaveBeenLastCalledWith({ where: { id: "p1" }, data: { username: "miguelv" } })
  })

  it("stores the user id on the phone contact when it is free", async () => {
    m.upsert.mockResolvedValue({ ...base, id: "p1", waId: PHONE, userId: null })
    m.update.mockResolvedValue({ ...base, id: "p1", waId: PHONE, userId: USER })

    const contact = await resolveContact({ waId: PHONE, userId: USER, seenAt: SEEN })

    expect(m.update).toHaveBeenLastCalledWith({ where: { id: "p1" }, data: { userId: USER } })
    expect(contact.userId).toBe(USER)
  })

  it("keeps the phone contact when another contact already owns the user id (A1)", async () => {
    m.findUnique
      .mockResolvedValueOnce({ ...base, id: "u1", waId: null, userId: USER })
      .mockResolvedValueOnce({ ...base, id: "p1", waId: PHONE, userId: null })
    m.upsert.mockResolvedValue({ ...base, id: "p1", waId: PHONE, userId: null })
    m.update.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "t" }))

    const contact = await resolveContact({ waId: PHONE, userId: USER, seenAt: SEEN })

    expect(contact.id).toBe("p1")
    expect(console.warn).toHaveBeenCalled()
  })

  it("rejects an event with neither phone nor user id", async () => {
    await expect(resolveContact({ waId: null, userId: null, seenAt: SEEN })).rejects.toThrow()
  })
})

describe("leads need a phone (username contacts)", () => {
  it("ensureLead skips a contact without phone instead of throwing", async () => {
    await expect(ensureLead({ id: "u1", waId: null, profileName: "Miguel" })).resolves.toEqual({
      lead: null,
      created: false,
      noPhone: true,
    })
    expect(m.leadCreate).not.toHaveBeenCalled()
  })

  it("lead recovery only looks at contacts with a phone", async () => {
    m.findMany.mockResolvedValue([])

    await recoverMissingLeads()

    expect(m.findMany.mock.calls[0][0].where).toMatchObject({ waId: { not: null } })
  })
})
