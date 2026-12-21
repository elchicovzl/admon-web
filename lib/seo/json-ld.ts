/**
 * JSON for a `<script type="application/ld+json">` tag. `JSON.stringify` leaves `<` as is, so a
 * title containing `</script>` would close the tag and run what follows. Escaping `<`, `>`, `&`
 * and the U+2028/U+2029 separators keeps it valid JSON that cannot leave the script.
 */
const LINE_SEPARATORS = String.fromCharCode(0x2028, 0x2029)
const UNSAFE = new RegExp(`[<>&${LINE_SEPARATORS}]`, 'g')

export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(UNSAFE, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}
