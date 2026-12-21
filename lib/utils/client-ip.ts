/**
 * Client IP for rate limits. The site is behind Cloudflare, which overwrites `cf-connecting-ip`
 * with the visitor's address, so a client going through Cloudflare cannot choose it. Without it
 * (local, or a request that reached the origin directly) the rightmost `x-forwarded-for` entry is
 * used: the one the proxy in front of the app appended. Leftmost entries are client-controlled.
 */
export function clientIp(get: (name: string) => string | null): string {
  const cloudflare = get('cf-connecting-ip')?.trim()
  if (cloudflare) return cloudflare
  const entries = (get('x-forwarded-for') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  return entries[entries.length - 1] ?? 'unknown'
}
