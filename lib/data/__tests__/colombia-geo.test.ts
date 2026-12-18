import { describe, it, expect } from 'vitest'
import {
  DEPARTAMENTOS_COLOMBIA,
  MUNICIPIOS_POR_DEPARTAMENTO,
  getMunicipiosPorDepartamento,
} from '@/lib/data/colombia-geo'

describe('colombia-geo', () => {
  it('lists all 125 municipios of Antioquia', () => {
    const antioquia = getMunicipiosPorDepartamento('antioquia')
    expect(antioquia).toHaveLength(125)
    expect(antioquia).toEqual(
      expect.arrayContaining(['Medellín', 'El Carmen de Viboral', 'Santa Fé de Antioquia', 'Yondó'])
    )
  })

  it('covers the full DIVIPOLA list (1,103 municipios + 18 non-municipalized areas + Bogotá)', () => {
    const total = Object.values(MUNICIPIOS_POR_DEPARTAMENTO).reduce((n, list) => n + list.length, 0)
    expect(total).toBe(1122)
  })

  it('has a municipio list for every departamento and no duplicates within one', () => {
    for (const { value } of DEPARTAMENTOS_COLOMBIA) {
      const list = getMunicipiosPorDepartamento(value)
      expect(list.length, value).toBeGreaterThan(0)
      expect(new Set(list).size, value).toBe(list.length)
    }
  })

  it('keeps "Bogotá" under Cundinamarca so saved addresses still match', () => {
    expect(getMunicipiosPorDepartamento('cundinamarca')).toContain('Bogotá')
  })

  it('returns an empty list for an unknown departamento', () => {
    expect(getMunicipiosPorDepartamento('nope')).toEqual([])
  })
})
