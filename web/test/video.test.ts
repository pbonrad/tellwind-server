import { describe, expect, it } from 'vitest'
import { frameTimes, videoFileName } from '../src/replay/video.ts'

describe('video frames', () => {
  const replay = { start: 0, end: 3_600_000 } // a one-hour track

  it('30 frames a second; still for 1 s at the start and 2 s at the end; the track at an even pace', () => {
    const times = frameTimes(replay, 30)
    expect(times).toHaveLength(900)
    expect(times.slice(0, 31).every((ms) => ms === 0)).toBe(true)
    expect(times.slice(-61).every((ms) => ms === 3_600_000)).toBe(true)
    const moving = times.slice(30, 840)
    const steps = moving.slice(1).map((ms, i) => ms - moving[i]!)
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(1e-6)
  })

  it('short videos have no still parts', () => {
    const times = frameTimes(replay, 5)
    expect(times).toHaveLength(150)
    expect(times[0]).toBe(0)
    expect(times[1]).toBeGreaterThan(0)
    expect(times.at(-1)).toBe(3_600_000)
  })

  it('names the file after the date and the places, in plain letters', () => {
    const end = (name: string | null, ts: string) => ({ ts, place: name ? { name, country: 'DK' } : null, position: { latitude: 0, longitude: 0 }, placeEdited: false, home: false, harbour: null })
    expect(videoFileName({ start: end('Marstal', '2026-11-28T10:00:00Z'), end: end('Sønderborg', '2026-11-28T15:20:00Z'), ended: true }, 'mp4')).toBe(
      'tellwind-2026-11-28-marstal-sonderborg.mp4',
    )
    expect(videoFileName({ start: end(null, '2026-06-01T08:00:00Z'), end: end('Ærøskøbing', '2026-06-01T12:00:00Z'), ended: true }, 'webm')).toBe(
      'tellwind-2026-06-01-position-aeroskobing.webm',
    )
  })
})
