import { describe, expect, it } from 'vitest'
import { t, tn, translator } from '../src/i18n/index.ts'

describe('i18n', () => {
  it('looks up texts and fills in values', () => {
    expect(t('nav.tracks')).toBe('Tracks')
    expect(t('user.signedInAs', { username: 'skipper' })).toBe('Logged in as skipper')
  })

  it('plural forms by count, with the count formatted', () => {
    expect(tn('count.tracks', 1)).toBe('1 track')
    expect(tn('count.tracks', 0)).toBe('0 tracks')
    expect(tn('count.tracks', 1234)).toBe('1,234 tracks')
  })

  it('unknown languages fall back to English', () => {
    expect(translator('xx').language).toBe('en')
    expect(translator('xx').t('nav.trips')).toBe('Trips')
  })

  it('leaves unknown placeholders visible (a missing value is a bug, not empty text)', () => {
    expect(t('user.signedInAs')).toBe('Logged in as {username}')
  })
})
