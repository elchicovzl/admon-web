import { describe, expect, it } from 'vitest'
import nextConfig from '../../next.config.mjs'

describe('security headers (next.config)', () => {
  it('does not advertise the framework', () => {
    expect(nextConfig.poweredByHeader).toBe(false)
  })

  it('sends the security headers on every route', async () => {
    expect(nextConfig.headers).toBeTypeOf('function')
    const rules = await nextConfig.headers!()
    const all = rules.find((rule: { source: string }) => rule.source === '/:path*')
    expect(all).toBeDefined()
    const headers = Object.fromEntries(all!.headers.map((h: { key: string; value: string }) => [h.key, h.value]))

    expect(headers).toEqual({
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Strict-Transport-Security': 'max-age=31536000',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    })
  })
})
