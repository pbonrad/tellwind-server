import { describe, expect, it } from 'vitest'
import { seaAt, seaNear } from '../src/geo/seas.ts'

describe('names of seas', () => {
  it.each([
    ['English Channel', [-0.4, 50.3]],
    ['Baltic Sea', [18, 57]],
    ['Bay of Biscay', [-5.7, 46.5]],
    ['Adriatic Sea', [17.5, 42]],
    // the bay, not the sea it is part of
    ['Gulf of Finland', [24.4, 59.9]],
    // also elsewhere
    ['Caribbean Sea', [-70, 15]],
  ] as [string, [number, number]][])('%s', (name, at) => expect(seaAt(at)).toBe(name))
  it('none on land; the nearest for a bay without a name on this map', () => {
    expect(seaAt([10, 51])).toBeNull()
    expect(seaNear([10, 51])).toBeNull()
    const kiel: [number, number] = [10.75, 54.5]
    expect(seaAt(kiel)).toBeNull()
    expect(seaNear(kiel)).toMatch(/Baltic Sea|Mecklenburg/)
  })
})
