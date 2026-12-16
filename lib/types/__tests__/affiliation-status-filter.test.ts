import { describe, expect, it } from 'vitest'
import { AffiliationSubProcessStatus as S } from '@prisma/client'
import {
  AffiliationStatusFilterLabels,
  countReturnedSubProcesses,
  matchesAffiliationStatusFilter,
} from '../affiliation.types'

const subs = (...statuses: S[]) => statuses.map((status) => ({ status }))

describe('affiliation status filter (S1)', () => {
  it('offers "Con devoluciones" next to the global statuses', () => {
    expect(AffiliationStatusFilterLabels.returned).toBe('Con devoluciones')
    expect(Object.keys(AffiliationStatusFilterLabels)).toEqual([
      'not_started',
      'in_progress',
      'completed',
      'returned',
    ])
  })

  it('"returned" matches affiliations with at least one RETURNED sub-process', () => {
    expect(matchesAffiliationStatusFilter(subs(S.IN_PROGRESS, S.RETURNED), 'returned')).toBe(true)
    expect(matchesAffiliationStatusFilter(subs(S.RETURNED), 'returned')).toBe(true)
  })

  it('"returned" excludes affiliations without RETURNED sub-processes', () => {
    expect(matchesAffiliationStatusFilter(subs(S.IN_PROGRESS, S.COMPLETED), 'returned')).toBe(false)
    expect(matchesAffiliationStatusFilter([], 'returned')).toBe(false)
    expect(matchesAffiliationStatusFilter(undefined, 'returned')).toBe(false)
  })

  it('global statuses keep their previous behavior', () => {
    expect(matchesAffiliationStatusFilter(subs(S.COMPLETED, S.COMPLETED), 'completed')).toBe(true)
    expect(matchesAffiliationStatusFilter(subs(S.IN_REVIEW, S.RETURNED), 'in_progress')).toBe(true)
    expect(matchesAffiliationStatusFilter(subs(S.RETURNED), 'not_started')).toBe(true)
    expect(matchesAffiliationStatusFilter(subs(S.RETURNED), 'completed')).toBe(false)
  })

  it('counts RETURNED sub-processes for the row badge', () => {
    expect(countReturnedSubProcesses(subs(S.RETURNED, S.COMPLETED, S.RETURNED))).toBe(2)
    expect(countReturnedSubProcesses(undefined)).toBe(0)
  })
})
