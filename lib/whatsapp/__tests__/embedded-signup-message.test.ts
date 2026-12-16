import { describe, expect, it } from "vitest"
import { parseEmbeddedSignupMessage } from "../embedded-signup-message"

const FB = "https://www.facebook.com"

function finish(event: string, data: Record<string, unknown>) {
  return JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event, data })
}

describe("parseEmbeddedSignupMessage", () => {
  it("reads the Coexistence finish event (waba id, optional phone and business ids)", () => {
    expect(parseEmbeddedSignupMessage(FB, finish("FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", { waba_id: "1001", business_id: "3003" }))).toEqual({
      kind: "finish",
      wabaId: "1001",
      phoneNumberId: undefined,
      businessId: "3003",
    })
    expect(parseEmbeddedSignupMessage(FB, finish("FINISH", { waba_id: "1001", phone_number_id: "2002" }))).toMatchObject({
      kind: "finish",
      phoneNumberId: "2002",
    })
  })

  it("accepts an already parsed object", () => {
    expect(parseEmbeddedSignupMessage(FB, { type: "WA_EMBEDDED_SIGNUP", event: "CANCEL", data: { current_step: "PHONE_NUMBER_SETUP" } })).toEqual({
      kind: "cancel",
      step: "PHONE_NUMBER_SETUP",
    })
  })

  it("reads an error event", () => {
    expect(parseEmbeddedSignupMessage(FB, finish("ERROR", { error_message: "Algo falló", error_code: "524126" }))).toEqual({
      kind: "error",
      message: "Algo falló",
    })
  })

  it("ignores messages from other origins, even look-alike hosts", () => {
    const payload = finish("FINISH", { waba_id: "1001" })
    expect(parseEmbeddedSignupMessage("https://evil.example", payload)).toBeNull()
    expect(parseEmbeddedSignupMessage("https://notfacebook.com", payload)).toBeNull()
    expect(parseEmbeddedSignupMessage("https://facebook.com.evil.example", payload)).toBeNull()
    expect(parseEmbeddedSignupMessage("http://www.facebook.com", payload)).toBeNull()
    expect(parseEmbeddedSignupMessage("https://web.facebook.com", payload)).not.toBeNull()
  })

  it("ignores other message types, junk, and a finish without a valid WABA id", () => {
    expect(parseEmbeddedSignupMessage(FB, JSON.stringify({ type: "OTHER" }))).toBeNull()
    expect(parseEmbeddedSignupMessage(FB, "not json")).toBeNull()
    expect(parseEmbeddedSignupMessage(FB, finish("FINISH", {}))).toBeNull()
    expect(parseEmbeddedSignupMessage(FB, finish("FINISH", { waba_id: "../x" }))).toBeNull()
  })
})
