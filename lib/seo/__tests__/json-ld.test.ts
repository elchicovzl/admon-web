import { describe, expect, it } from 'vitest'
import { serializeJsonLd } from '../json-ld'

describe('serializeJsonLd (S3)', () => {
  it('cannot be closed by content: </script> and HTML comments come out escaped', () => {
    const out = serializeJsonLd({ headline: '</script><script>alert(1)</script>', note: '<!-- x --> & y' })

    expect(out).not.toContain('</script>')
    expect(out).not.toContain('<!--')
    expect(out).not.toContain('<')
    expect(out).not.toContain('>')
    expect(out).not.toContain('&')
  })

  it('escapes the line separators JSON allows but JavaScript does not', () => {
    const out = serializeJsonLd({ a: `x${String.fromCharCode(0x2028)}y${String.fromCharCode(0x2029)}z` })

    expect(out).toBe('{"a":"x\\u2028y\\u2029z"}')
  })

  it('still parses back to the same object', () => {
    const value = { '@type': 'Article', headline: 'Ana & <Pedro> «Ley 100»', n: 1 }

    expect(JSON.parse(serializeJsonLd(value))).toEqual(value)
  })
})
