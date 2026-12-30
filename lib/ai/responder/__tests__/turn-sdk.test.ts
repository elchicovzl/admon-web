import { createAnthropic } from "@ai-sdk/anthropic"
import { generateText, hasToolCall, isStepCount } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { describe, expect, it, vi } from "vitest"
import { buildSystemMessages, buildSystemPrompt, type TurnContext } from "../prompt"
import { buildResponderTools } from "../tools"

/**
 * The real AI SDK loop with a scripted model (no network): checks the assumptions turn.ts relies on —
 * a terminal tool without `execute` ends the loop, and `steps[].toolCalls` carries `toolName` and the
 * parsed `input`.
 */

const usage = { inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 20, text: 20, reasoning: 0 } }

function scriptedModel(responses: { toolName: string; input: unknown }[]) {
  let call = 0
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const next = responses[Math.min(call++, responses.length - 1)]
      return {
        content: [{ type: "tool-call", toolCallId: `call-${call}`, toolName: next.toolName, input: JSON.stringify(next.input) }],
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage,
        warnings: [],
      }
    },
  })
}

describe("responder tools in the real AI SDK loop", () => {
  it("runs searchKnowledge, stops at sendReply and exposes both calls with parsed input", async () => {
    const search = vi.fn(async () => ({ status: "OK" as const, results: [{ sourceId: "chunk-1", document: "Guía", section: null, text: "Cédula" }] }))
    const model = scriptedModel([
      { toolName: "searchKnowledge", input: { query: "requisitos" } },
      { toolName: "sendReply", input: { type: "ANSWER", text: "Necesita la cédula.", sourceIds: ["chunk-1"] } },
      // A third step must never be requested.
      { toolName: "searchKnowledge", input: { query: "otra" } },
    ])

    const result = await generateText({
      model,
      prompt: "¿Qué necesito?",
      tools: buildResponderTools({ searchKnowledge: search, recordIdentityDocument: vi.fn() }),
      toolChoice: "auto",
      stopWhen: [isStepCount(4), hasToolCall("sendReply"), hasToolCall("escalateToHuman")],
    })

    expect(search).toHaveBeenCalledTimes(1)
    expect(result.steps).toHaveLength(2)
    const calls = result.steps.flatMap((step) => step.toolCalls)
    expect(calls.map((call) => call.toolName)).toEqual(["searchKnowledge", "sendReply"])
    expect(calls[1].input).toEqual({ type: "ANSWER", text: "Necesita la cédula.", sourceIds: ["chunk-1"] })
    expect(result.totalUsage.inputTokens).toBe(200)
  })

  it("stops at escalateToHuman too", async () => {
    const result = await generateText({
      model: scriptedModel([{ toolName: "escalateToHuman", input: { reason: "USER_REQUEST", summary: "Quiere un asesor" } }]),
      prompt: "asesor",
      tools: buildResponderTools({ searchKnowledge: vi.fn(), recordIdentityDocument: vi.fn() }),
      toolChoice: "auto",
      stopWhen: [isStepCount(4), hasToolCall("sendReply"), hasToolCall("escalateToHuman")],
    })

    expect(result.steps).toHaveLength(1)
    expect(result.steps[0].toolCalls[0]).toMatchObject({ toolName: "escalateToHuman", input: { reason: "USER_REQUEST" } })
  })

  it("keeps going after recordIdentityDocument and stops at the reply that follows", async () => {
    const record = vi.fn()
    const document = { documentType: "NIT", number: "900.123.456-7", fullName: "", businessName: "Comercial Andes SAS" }
    const result = await generateText({
      model: scriptedModel([
        { toolName: "recordIdentityDocument", input: document },
        { toolName: "sendReply", input: { type: "SMALLTALK", text: "Recibí el RUT.", sourceIds: [] } },
      ]),
      prompt: "[Imagen] Este es el RUT",
      tools: buildResponderTools({ searchKnowledge: vi.fn(), recordIdentityDocument: record }),
      toolChoice: "auto",
      stopWhen: [isStepCount(4), hasToolCall("sendReply"), hasToolCall("escalateToHuman")],
    })

    expect(record).toHaveBeenCalledWith(document)
    expect(result.steps.flatMap((step) => step.toolCalls).map((call) => call.toolName)).toEqual(["recordIdentityDocument", "sendReply"])
  })
})

describe("prompt caching in the request sent to Anthropic", () => {
  const context: TurnContext = {
    firstName: "Ana",
    contactKind: "CLIENT",
    now: new Date("2026-10-23T15:30:00Z"),
    isBusinessHours: true,
    nextBusinessSlot: null,
    isFirstReply: false,
  }

  /** Runs one call through the real provider with a fake `fetch` and returns the request body. */
  async function requestBody(turn: TurnContext) {
    const bodies: { system: Record<string, unknown>[]; tools: unknown[]; messages: unknown[] }[] = []
    const anthropic = createAnthropic({
      apiKey: "test",
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)))
        return new Response(
          JSON.stringify({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-opus-5-5",
            content: [{ type: "text", text: "ok" }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 2000, cache_creation_input_tokens: 300 },
          }),
          { headers: { "content-type": "application/json" } }
        )
      },
    })
    const result = await generateText({
      model: anthropic("claude-opus-5-5"),
      system: buildSystemMessages(turn),
      messages: [{ role: "user", content: "Hola" }],
      tools: buildResponderTools({ searchKnowledge: vi.fn(), recordIdentityDocument: vi.fn() }),
      toolChoice: "auto",
      providerOptions: { anthropic: { effort: "medium" } },
    })
    return { body: bodies[0], usage: result.totalUsage }
  }

  it("marks only the fixed instructions, for one hour, and leaves the turn context out of the cache", async () => {
    const { body } = await requestBody(context)

    expect(body.system).toHaveLength(2)
    expect(body.system[0]).toEqual({ type: "text", text: buildSystemPrompt(), cache_control: { type: "ephemeral", ttl: "1h" } })
    expect(body.system[1].text).toContain("«Ana»")
    expect(body.system[1]).not.toHaveProperty("cache_control")
    expect(JSON.stringify([body.tools, body.messages])).not.toContain("cache_control")
  })

  it("sends the same tools and fixed instructions for every conversation, so they share the cache", async () => {
    const one = await requestBody(context)
    const other = await requestBody({ ...context, firstName: "Luis", contactKind: "LEAD", isFirstReply: true, now: new Date("2026-10-24T20:00:00Z") })

    expect(JSON.stringify([other.body.tools, other.body.system[0]])).toBe(JSON.stringify([one.body.tools, one.body.system[0]]))
    expect(other.body.system[1]).not.toEqual(one.body.system[1])
  })

  it("reports the total input with its cached part, as the usage record expects", async () => {
    const { usage: total } = await requestBody(context)

    expect(total.inputTokens).toBe(2400)
    expect(total.inputTokenDetails).toMatchObject({ noCacheTokens: 100, cacheReadTokens: 2000, cacheWriteTokens: 300 })
  })
})
