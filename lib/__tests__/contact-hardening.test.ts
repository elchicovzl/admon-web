import { describe, expect, it, vi } from 'vitest'

vi.mock('resend', () => ({ Resend: vi.fn() }))
vi.mock('@react-email/render', () => ({ render: vi.fn() }))
vi.mock('@/emails/otp-email', () => ({ default: () => null }))
vi.mock('@/emails/login-success-email', () => ({ default: () => null }))
vi.mock('@/emails/affiliation-completed-email', () => ({ default: () => null }))
vi.mock('@/emails/subprocess-returned-email', () => ({ default: () => null }))

import { generateContactEmailHtml } from '../email'
import { clientIp } from '../utils/client-ip'

describe('contact email: visitor input is escaped (S2)', () => {
  const html = generateContactEmailHtml({
    fullName: '<a href="https://phish.example">Verifique su cuenta</a>',
    email: 'x@y.co"><script>alert(1)</script>',
    phone: '300"><img src=x>',
    subject: '<b>Urgente</b>',
    message: 'Hola & <script>alert(1)</script>\nlínea 2',
  })

  it('renders no tag the visitor wrote', () => {
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('href="https://phish.example"')
    expect(html).not.toContain('<img src=x>')
    expect(html).not.toContain('<b>Urgente</b>')
  })

  it('keeps the text readable and the line breaks', () => {
    expect(html).toContain('&lt;b&gt;Urgente&lt;/b&gt;')
    expect(html).toContain('Hola &amp; &lt;script&gt;alert(1)&lt;/script&gt;<br>línea 2')
  })
})

describe('contact rate limit IP (S2)', () => {
  const headers = (values: Record<string, string>) => (name: string) => values[name] ?? null

  it('uses the address Cloudflare reports, which a client cannot choose', () => {
    expect(clientIp(headers({ 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '1.1.1.1, 172.70.0.1' }))).toBe('198.51.100.7')
  })

  it('without Cloudflare, uses the address the proxy appended (rightmost), not the one the client sent', () => {
    expect(clientIp(headers({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 203.0.113.9' }))).toBe('203.0.113.9')
    expect(clientIp(headers({ 'x-forwarded-for': ' 1.1.1.1 ,  203.0.113.9 ' }))).toBe('203.0.113.9')
  })

  it('falls back to "unknown" without either header', () => {
    expect(clientIp(headers({}))).toBe('unknown')
  })
})
