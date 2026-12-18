import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { findUnique, update, processWebhookEvent, sweepUnprocessedEvents, recoverMissingLeads, applyTransitionForPort } = vi.hoisted(() => ({
  applyTransitionForPort: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  processWebhookEvent: vi.fn(),
  sweepUnprocessedEvents: vi.fn(),
  recoverMissingLeads: vi.fn(),
}))
vi.mock("../process-event", () => ({ processWebhookEvent }))
vi.mock("@/lib/db/prisma", () => ({ default: { whatsAppWebhookEvent: { findUnique, update } } }))
vi.mock("../sweeper", () => ({ sweepUnprocessedEvents }))
vi.mock("../contacts", () => ({ recoverMissingLeads }))
vi.mock("../send", () => ({ handleSendJobs: vi.fn() }))
vi.mock("../echoes", () => ({ handleEchoReconcileJobs: vi.fn() }))
vi.mock("../media", () => ({ handleMediaJobs: vi.fn() }))
vi.mock("../transitions", () => ({ applyTransitionForPort }))

import { dbNotifyPort } from "@/lib/notifications/notify"
import { getNotifyPort, noopNotifyPort, setNotifyPort } from "@/lib/notifications/port"
import { clearWorkerRegistry, getRegisteredWorkers } from "@/lib/queue/workers"
import { applyTransitionPort, setApplyTransitionPort } from "../transition-port"
import { handleEventJobs, handleSweepJobs, registerWhatsAppWorkers, setEventProcessor } from "../event-worker"

const job = { id: "j1", name: "wa.event.process", data: { eventId: "e1" } } as never
const event = { id: "e1", kind: "MESSAGE", wamid: "wamid.1", payload: {}, processedAt: null }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("WHATSAPP_ENABLED", "true")
  update.mockResolvedValue({})
  findUnique.mockResolvedValue(event)
  setEventProcessor(undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
  clearWorkerRegistry()
})

describe("handleEventJobs", () => {
  it("counts the attempt and marks the event processed after the processor succeeds", async () => {
    const processor = vi.fn(async () => {})
    setEventProcessor(processor)

    await handleEventJobs([job])

    expect(processor).toHaveBeenCalledWith(expect.objectContaining({ id: "e1" }))
    expect(update.mock.calls[0][0].data).toEqual({ attempts: { increment: 1 } })
    expect(update.mock.calls[1][0].data).toMatchObject({ processedAt: expect.any(Date), lastError: null })
  })

  it("leaves a deferred event unprocessed and does not burn an attempt", async () => {
    setEventProcessor(async () => "deferred")

    await handleEventJobs([job])

    const datas = update.mock.calls.map((call) => call[0].data)
    expect(datas).toEqual([{ attempts: { increment: 1 } }, { attempts: { decrement: 1 } }])
    expect(datas.some((data) => "processedAt" in data)).toBe(false)
  })

  it("keeps the raw event unprocessed, records the error and rethrows so pg-boss retries (S-WC-9)", async () => {
    setEventProcessor(async () => {
      throw new Error("boom")
    })

    await expect(handleEventJobs([job])).rejects.toThrow("boom")

    const datas = update.mock.calls.map((call) => call[0].data)
    expect(datas.some((data) => "processedAt" in data)).toBe(false)
    expect(datas.at(-1)).toEqual({ lastError: "Error: boom" })
  })

  it("leaves the event for the sweeper when no processor is registered yet", async () => {
    await handleEventJobs([job])

    expect(update).toHaveBeenCalledTimes(1) // attempts only
    expect(update.mock.calls[0][0].data).toEqual({ attempts: { increment: 1 } })
  })

  it("skips events that are missing or already processed", async () => {
    const processor = vi.fn()
    setEventProcessor(processor)
    findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...event, processedAt: new Date() })

    await handleEventJobs([job, job])

    expect(processor).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it("is a no-op while WHATSAPP_ENABLED is off (S-WC-10)", async () => {
    vi.stubEnv("WHATSAPP_ENABLED", "false")
    const processor = vi.fn()
    setEventProcessor(processor)

    await handleEventJobs([job])

    expect(findUnique).not.toHaveBeenCalled()
    expect(processor).not.toHaveBeenCalled()
  })
})

describe("handleSweepJobs", () => {
  it("re-queues stale events, then recovers leads whose creation failed (LD-2)", async () => {
    await handleSweepJobs()

    expect(sweepUnprocessedEvents).toHaveBeenCalledTimes(1)
    expect(recoverMissingLeads).toHaveBeenCalledTimes(1)
  })

  it("does nothing while WHATSAPP_ENABLED is off", async () => {
    vi.stubEnv("WHATSAPP_ENABLED", "false")

    await handleSweepJobs()

    expect(sweepUnprocessedEvents).not.toHaveBeenCalled()
    expect(recoverMissingLeads).not.toHaveBeenCalled()
  })
})

describe("handleEventJobs batches", () => {
  it("processes the rest of a batch after one event fails, then rethrows the failure for retry", async () => {
    const second = { id: "j2", name: "wa.event.process", data: { eventId: "e2" } } as never
    findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({ ...event, id: where.id }))
    const processor = vi.fn(async (stored: { id: string }) => {
      if (stored.id === "e1") throw new Error("boom")
    })
    setEventProcessor(processor)

    await expect(handleEventJobs([job, second])).rejects.toThrow("boom")

    expect(processor).toHaveBeenCalledTimes(2)
    const processed = update.mock.calls.filter((call) => "processedAt" in call[0].data).map((call) => call[0].where.id)
    expect(processed).toEqual(["e2"])
    expect(update.mock.calls.find((call) => call[0].where.id === "e1" && "lastError" in call[0].data)?.[0].data.lastError).toBe("Error: boom")
  })
})

describe("registerWhatsAppWorkers", () => {
  it("registers the process and sweep handlers once, even if called twice", () => {
    registerWhatsAppWorkers()
    registerWhatsAppWorkers()

    expect(getRegisteredWorkers().map((worker) => worker.queue).sort()).toEqual([
      "wa.echo.reconcile",
      "wa.event.process",
      "wa.event.sweep",
      "wa.media.download",
      "wa.message.send",
    ])
  })

  it("fetches wa.event.process jobs in batches so a backlog drains faster than one job per poll", () => {
    registerWhatsAppWorkers()

    const worker = getRegisteredWorkers().find((registered) => registered.queue === "wa.event.process")
    expect(worker?.options).toEqual({ batchSize: 20 })
  })

  it("installs the real event processor so stored events are processed (S-WC-9 path)", async () => {
    registerWhatsAppWorkers()

    await handleEventJobs([job])

    expect(processWebhookEvent).toHaveBeenCalledWith(expect.objectContaining({ id: "e1" }))
    expect(update.mock.calls.at(-1)?.[0].data).toMatchObject({ processedAt: expect.any(Date) })
  })

  it("swaps the PR1.4 stand-in for the real state machine behind the transition port (PR2.1)", async () => {
    setApplyTransitionPort() // the stand-in
    applyTransitionForPort.mockResolvedValue(true)

    registerWhatsAppWorkers()

    const request = { conversationId: "c1", event: "HUMAN_ECHO", actor: "PHONE_APP", reason: "echo:w1" } as const
    await expect(applyTransitionPort(request)).resolves.toBe(true)
    expect(applyTransitionForPort).toHaveBeenCalledWith(request)
    setApplyTransitionPort()
  })

  it("registers the in-app notification fan-out behind the notify port (PR4.1)", () => {
    setNotifyPort()
    expect(getNotifyPort()).toBe(noopNotifyPort)

    registerWhatsAppWorkers()

    expect(getNotifyPort()).toBe(dbNotifyPort)
    setNotifyPort()
  })

  it("keeps a processor that was set explicitly", () => {
    const custom = vi.fn(async () => {})
    setEventProcessor(custom)

    registerWhatsAppWorkers()

    return handleEventJobs([job]).then(() => {
      expect(custom).toHaveBeenCalledTimes(1)
      expect(processWebhookEvent).not.toHaveBeenCalled()
    })
  })
})
