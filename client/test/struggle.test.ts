// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { settings } from '../src/game/settings'
import { StrugglePrompt } from '../src/ui/struggle'

let prompt: StrugglePrompt
const get = (id: string) => document.getElementById(id)!
afterEach(() => {
  prompt.dispose()
  settings.reduceIntensity = false
})

describe('StrugglePrompt', () => {
  it.each([[false, 'SPACE', 'Hammer SPACE to break free'], [true, 'TAP', 'Tap fast to break free']])('says what to hammer on (touch: %s)', (touch, key, word) => {
    prompt = new StrugglePrompt(touch)
    expect(get('struggle').hidden).toBe(true)
    prompt.update({ progress: 0, left: 1 }, 0)
    expect([get('struggle').hidden, get('struggle-key').textContent, get('struggle-word').textContent]).toEqual([false, key, word])
    prompt.update(null, 0)
    expect(get('struggle').hidden).toBe(true)
  })

  it('fills one ring and empties the other, which look different in more than colour', () => {
    prompt = new StrugglePrompt(false)
    /** The painted share of the ring that the time runs out on. */
    const painted = () => get('struggle-time').getAttribute('stroke-dasharray')!.split(' ').map(Number).filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0)
    const shares = [1, 0.5, 0.1, 0].map((left) => {
      prompt.update({ progress: 1 - left, left }, 0)
      return [Number(get('struggle-progress').getAttribute('stroke-dashoffset')), Math.round(painted())]
    })
    expect(shares.map((s) => s[0])).toEqual([100, 50, 10, 0])
    for (let i = 1; i < shares.length; i++) expect(shares[i]![1]!).toBeLessThan(shares[i - 1]![1]!)
    expect(shares.at(-1)![1]).toBe(0)
    expect(Number(get('struggle-progress').getAttribute('stroke-width'))).toBeGreaterThan(3 * Number(get('struggle-time').getAttribute('stroke-width')))
  })

  it('answers a press at once, without waiting for the server, but not where less was asked for', () => {
    prompt = new StrugglePrompt(false)
    const pressed = () => get('struggle-target').classList.contains('pressed')
    const view = { progress: 0, left: 1 }
    prompt.press(1000)
    prompt.update(view, 1000)
    expect(pressed()).toBe(true)
    prompt.update(view, 1100)
    expect(pressed()).toBe(false)
    settings.reduceIntensity = true
    prompt.press(1200)
    prompt.update(view, 1200)
    expect(pressed()).toBe(false)
  })
})
