import { describe, expect, it } from 'vitest'
import { tendencyOf, trendText } from '../src/dashboard/PressureTrend.tsx'

describe('pressure tendency', () => {
  it('in the shipping forecast words over 3 hours', () => {
    expect(tendencyOf(0)).toBe('steady')
    expect(tendencyOf(-40)).toBe('steady')
    expect(tendencyOf(100)).toBe('risingSlowly')
    expect(tendencyOf(-150)).toBe('fallingSlowly')
    expect(tendencyOf(-250)).toBe('falling')
    expect(tendencyOf(350)).toBe('rising')
    expect(tendencyOf(-400)).toBe('fallingQuickly')
    expect(tendencyOf(700)).toBe('risingQuickly')
  })
  it('says where it comes from', () => {
    expect(trendText({ change: -250, basis: 'observed' })).toBe('falling, 2.5 hPa in the last 3 hours')
    expect(trendText({ change: 120, basis: 'forecast' })).toBe('rising slowly, 1.2 hPa in the next 3 hours (forecast)')
    expect(trendText({ change: 10, basis: 'forecast' })).toBe('steady in the next 3 hours (forecast)')
  })
})
