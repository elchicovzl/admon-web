import { describe, expect, it } from "vitest"
import { ASSISTANT_INTRO, prefixConsent, privacyNotice, siteUrlFrom } from "../consent"

const SITE = "https://administracionsegura.co"

describe("first-contact notice (AI-5)", () => {
  it("introduces the assistant and links the privacy policy, without inviting the client to ask for an advisor", () => {
    expect(ASSISTANT_INTRO).toBe("Hola, le escribe el asistente virtual de Administración Segura.")
    expect(privacyNotice(SITE)).toBe("Al continuar, acepta nuestra política de datos: https://administracionsegura.co/privacy")
    expect(`${ASSISTANT_INTRO} ${privacyNotice(SITE)}`).not.toMatch(/asesor|persona|inteligencia artificial/i)
  })

  it("builds the link from NEXT_PUBLIC_SITE_URL, without a double slash, with the site's default", () => {
    expect(siteUrlFrom({ NEXT_PUBLIC_SITE_URL: "https://example.co/" })).toBe("https://example.co")
    expect(siteUrlFrom({})).toBe(SITE)
    expect(privacyNotice("https://example.co")).toContain("https://example.co/privacy")
  })
})

describe("prefixConsent (S-AI-2)", () => {
  it("wraps the first reply: introduction, the reply, and the privacy line at the end", () => {
    expect(prefixConsent("¿En qué le puedo ayudar?", null, SITE)).toBe(
      "Hola, le escribe el asistente virtual de Administración Segura. ¿En qué le puedo ayudar?\n\n" +
        "Al continuar, acepta nuestra política de datos: https://administracionsegura.co/privacy"
    )
  })

  it("leaves replies alone once the notice was sent", () => {
    expect(prefixConsent("Necesita su cédula.", new Date("2026-10-20T10:00:00Z"), SITE)).toBe("Necesita su cédula.")
  })

  it("wraps holding and handoff texts too, so no first message goes out without the notice", () => {
    const first = prefixConsent("Un asesor lo atenderá en breve.", null, SITE)

    expect(first.startsWith(ASSISTANT_INTRO)).toBe(true)
    expect(first.endsWith(privacyNotice(SITE))).toBe(true)
  })
})
