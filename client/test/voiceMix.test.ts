import { describe, expect, it } from 'vitest'
import { CLEAR_HZ, hearing, MUFFLED_HZ, silent, Speaking, voiceGain, voiceMix } from '../src/voice/mix'

const mix = (dx: number, dz: number, yaw = 0, clear = true) => voiceMix('near', { x: 10, z: 10 }, yaw, { x: 10 + dx, z: 10 + dz }, clear, silent())

describe('how loud', () => {
  it('is full to 3 m and silent from 15 m', () => {
    expect([0, 1, 3].map(voiceGain)).toEqual([1, 1, 1])
    expect([15, 16, 1000, Infinity, NaN].map(voiceGain)).toEqual([0, 0, 0, 0, 0])
    expect(voiceGain(9)).toBeCloseTo(0.5)
  })

  it('falls all the way without a step or a kink', () => {
    let [last, slope] = [1, 0]
    for (let d = 3.05; d < 15.2; d += 0.05) {
      const g = voiceGain(d)
      expect(g).toBeLessThanOrEqual(last)
      const now = (last - g) / 0.05
      expect(Math.abs(now - slope)).toBeLessThan(0.005)
      ;[last, slope] = [g, now]
    }
  })
})

describe('from which side', () => {
  it.each([
    // Yaw 0 faces +z, and the right hand is then at +x.
    ['ahead', 0, 5, 0, 0], ['behind', 0, -5, 0, 0], ['on the right', 5, 0, 0, 0.9], ['on the left', -5, 0, 0, -0.9],
    // A quarter turn faces +x, and the right hand is at −z.
    ['ahead after a turn', 5, 0, Math.PI / 2, 0], ['on the right after a turn', 0, -5, Math.PI / 2, 0.9],
  ])('%s', (_, dx, dz, yaw, pan) => expect(mix(dx, dz, yaw).pan).toBeCloseTo(pan))

  it('comes to the middle face to face', () => {
    expect(mix(0.1, 0).pan).toBeCloseTo(0.09)
    expect(mix(0, 0)).toEqual({ gain: 1, pan: 0, lowpassHz: CLEAR_HZ })
  })
})

it('is dull round a corner, and no quieter for it', () => {
  expect(mix(0, 6, 0, false)).toEqual({ ...mix(0, 6), lowpassHz: MUFFLED_HZ })
})

describe('who hears whom', () => {
  it('is everybody the living, and the dead only each other', () => {
    expect([hearing('in', 'in'), hearing('out', 'in'), hearing('out', 'out'), hearing('in', 'out')]).toEqual(['near', 'near', 'everywhere', 'not'])
  })

  it('is at any distance, or not at all, whatever the walls', () => {
    const far = { x: 500, z: 0 }
    const near = { x: 0, z: 1 }
    const ear = { x: 0, z: 0 }
    expect(voiceMix('everywhere', ear, 1, far, false, silent())).toEqual({ gain: 1, pan: 0, lowpassHz: CLEAR_HZ })
    expect(voiceMix('not', ear, 1, near, true, silent()).gain).toBe(0)
  })
})

it('takes gaps between words for speaking, and quiet for quiet', () => {
  const s = new Speaking()
  expect([s.update(0.001, 0), s.update(0.05, 100), s.update(0, 400), s.update(0, 451)]).toEqual([false, true, true, false])
})
