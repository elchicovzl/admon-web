import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  requireSuperAdmin: vi.fn(),
  complete: vi.fn(),
  requestSync: vi.fn(),
  state: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock("@/lib/whatsapp/access", () => ({ requireWhatsAppSuperAdmin: m.requireSuperAdmin }))
vi.mock("next/cache", () => ({ revalidatePath: m.revalidatePath }))
vi.mock("@/lib/whatsapp/coexistence-onboarding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/whatsapp/coexistence-onboarding")>()),
  completeCoexistenceSignup: m.complete,
  requestCoexistenceSync: m.requestSync,
  getCoexistenceState: m.state,
}))

import { CoexistenceError } from "@/lib/whatsapp/coexistence-onboarding"
import {
  completeCoexistenceOnboarding,
  getCoexistenceOnboarding,
  requestCoexistenceDataSync,
} from "../whatsapp-coexistence.actions"

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  m.requireSuperAdmin.mockResolvedValue({ authorized: true, userId: "admin-1" })
})

const everyAction: Array<[string, () => Promise<{ success: boolean; error?: string }>]> = [
  ["getCoexistenceOnboarding", () => getCoexistenceOnboarding()],
  ["completeCoexistenceOnboarding", () => completeCoexistenceOnboarding({ code: "C", wabaId: "1001" })],
  ["requestCoexistenceDataSync", () => requestCoexistenceDataSync({ kind: "history" })],
]

describe.each(everyAction)("%s: SUPER_ADMIN only (S2, S3)", (_name, run) => {
  it("rejects without calling Meta or the database", async () => {
    m.requireSuperAdmin.mockResolvedValue({ authorized: false, error: "Solo un super administrador" })

    await expect(run()).resolves.toEqual({ success: false, error: "Solo un super administrador" })
    expect(m.complete).not.toHaveBeenCalled()
    expect(m.requestSync).not.toHaveBeenCalled()
    expect(m.state).not.toHaveBeenCalled()
  })
})

describe("completeCoexistenceOnboarding", () => {
  it("passes the signup data with the acting admin and returns the connected number", async () => {
    m.complete.mockResolvedValue({ wabaId: "1001", phoneNumberId: "2002", displayPhoneNumber: "+57 300" })

    const result = await completeCoexistenceOnboarding({ code: "C", wabaId: "1001", phoneNumberId: "2002", businessId: "3003" })

    expect(m.complete).toHaveBeenCalledWith({ code: "C", wabaId: "1001", phoneNumberId: "2002", businessId: "3003", userId: "admin-1" })
    expect(result).toEqual({ success: true, data: { wabaId: "1001", phoneNumberId: "2002", displayPhoneNumber: "+57 300" } })
    expect(m.revalidatePath).toHaveBeenCalledWith("/dashboard/settings")
  })

  it("rejects invalid input", async () => {
    await expect(completeCoexistenceOnboarding({ code: "", wabaId: "1001" })).resolves.toMatchObject({ success: false })
    await expect(completeCoexistenceOnboarding({ code: "C", wabaId: "../me" })).resolves.toMatchObject({ success: false })
    expect(m.complete).not.toHaveBeenCalled()
  })

  it("shows rule and Meta errors, hides unexpected ones", async () => {
    m.complete.mockRejectedValueOnce(new CoexistenceError("Meta rechazó el código"))
    await expect(completeCoexistenceOnboarding({ code: "C", wabaId: "1001" })).resolves.toEqual({ success: false, error: "Meta rechazó el código" })

    m.complete.mockRejectedValueOnce(new Error("db down"))
    await expect(completeCoexistenceOnboarding({ code: "C", wabaId: "1001" })).resolves.toEqual({
      success: false,
      error: "No se pudo completar la conexión del número",
    })
  })
})

describe("requestCoexistenceDataSync", () => {
  it("requests the given sync", async () => {
    m.requestSync.mockResolvedValue({ requestId: "R1" })
    await expect(requestCoexistenceDataSync({ kind: "contacts" })).resolves.toEqual({ success: true, data: { requestId: "R1" } })
    expect(m.requestSync).toHaveBeenCalledWith("contacts")
  })

  it("rejects an unknown kind", async () => {
    await expect(requestCoexistenceDataSync({ kind: "labels" as "history" })).resolves.toMatchObject({ success: false })
    expect(m.requestSync).not.toHaveBeenCalled()
  })
})

describe("getCoexistenceOnboarding", () => {
  it("returns the state", async () => {
    m.state.mockResolvedValue({ appId: "APP1" })
    await expect(getCoexistenceOnboarding()).resolves.toEqual({ success: true, data: { appId: "APP1" } })
  })
})
