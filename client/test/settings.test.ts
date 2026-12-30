// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Settings } from '../src/game/settings'

const make = (reduced = false) => new Settings(() => localStorage, reduced)
const DEFAULTS = { volume: 0.8, sensitivity: 1, tier: 'auto', reduceIntensity: false, mic: true, voiceVolume: 1 }
const all = ({ volume, sensitivity, tier, reduceIntensity, mic, voiceVolume }: Settings) => ({ volume, sensitivity, tier, reduceIntensity, mic, voiceVolume })

describe('Settings', () => {
  beforeEach(() => localStorage.clear())

  it('starts with the defaults, and takes calm from the system', () => {
    expect(all(make())).toEqual(DEFAULTS)
    expect(make(true).reduceIntensity).toBe(true)
  })

  it('keeps what was chosen, under one key', () => {
    const chosen = { volume: 0.25, sensitivity: 2, tier: 'low', reduceIntensity: true, mic: false, voiceVolume: 0.5 } as const
    Object.assign(make(), chosen)
    expect(all(make())).toEqual(chosen)
    expect(localStorage.length).toBe(1)
  })

  it('goes on following the system until the player says otherwise', () => {
    make(false).volume = 0.5
    expect(make(true).reduceIntensity).toBe(true)
    make(true).reduceIntensity = false
    expect(make(true).reduceIntensity).toBe(false)
  })

  it('stays within bounds and ignores nonsense', () => {
    const s = make()
    s.volume = 7
    s.sensitivity = 0
    expect([s.volume, s.sensitivity]).toEqual([1, 0.25])
    s.volume = NaN
    expect(s.volume).toBe(1)
  })

  it.each(['{', 'null', '[]', '7', '{"volume":"loud","sensitivity":null,"tier":"ultra","reduceIntensity":1,"mic":"x","voiceVolume":[]}'])(
    'survives stored %s', (junk) => {
      make().volume = 0.5
      localStorage.setItem(localStorage.key(0)!, junk)
      expect(all(make())).toEqual(DEFAULTS)
    })

  it('works for the session when storage is blocked', () => {
    const s = new Settings(() => {
      throw new DOMException('denied', 'SecurityError')
    }, false)
    s.volume = 0.3
    expect(s.volume).toBe(0.3)
  })

  it('tells listeners about changes only, until they stop listening', () => {
    const s = make()
    const heard = vi.fn()
    const stop = s.onChange(heard)
    s.volume = 0.8
    expect(heard).not.toHaveBeenCalled()
    s.volume = 0.7
    expect(heard).toHaveBeenCalledOnce()
    stop()
    s.volume = 0.6
    expect(heard).toHaveBeenCalledOnce()
  })
})
