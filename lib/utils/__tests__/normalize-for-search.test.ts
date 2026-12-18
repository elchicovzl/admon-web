import { describe, it, expect } from 'vitest'
import { normalizeForSearch } from '@/lib/utils/normalize-for-search'

describe('normalizeForSearch', () => {
  it('ignores accents and case so "medellin" matches "Medellín"', () => {
    expect(normalizeForSearch('Medellín')).toBe('medellin')
    expect(normalizeForSearch('ITAGÜÍ')).toBe('itagui')
    expect(normalizeForSearch('Peñol')).toBe('penol')
  })

  it('still matches plain substrings as before', () => {
    expect(normalizeForSearch('San Pedro de los Milagros')).toContain('pedro de')
  })
})
