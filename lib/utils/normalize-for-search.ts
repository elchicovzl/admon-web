/**
 * Lowercases and strips diacritics so "medellin" matches "Medellín".
 */
export function normalizeForSearch(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}
