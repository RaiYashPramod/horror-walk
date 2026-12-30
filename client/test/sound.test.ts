// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AudioView } from '../src/audio/engine'
import { Sound } from '../src/audio/sound'
import { settings } from '../src/game/settings'
import type { InputSource } from '../src/input/source'
import { FakeContext } from './fakeAudio'

const view: AudioView = {
  me: { pos: { x: 0, z: 0 }, moving: true, sprinting: false, crouched: false }, others: [], entity: null, lightStage: 0,
}

describe('Sound', () => {
  let ctx: FakeContext
  let sound: Sound
  let canvas: HTMLCanvasElement
  let enter: (active: boolean) => void
  let watching: boolean
  const make = vi.fn(() => ctx.asContext() as AudioContext | null)
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const volume = () => ctx.nodes.find((n) => n.outputs[0]?.kind === 'shaper' && n.outputs[0].outputs[0] === ctx.destination)!.gain.target

  beforeEach(() => {
    vi.useFakeTimers()
    make.mockClear()
    watching = false
    ctx = new FakeContext()
    canvas = document.createElement('canvas')
    sound = new Sound({ random: () => 0.5 }, make)
    sound.startWith({ onActiveChange: (cb: typeof enter) => (enter = cb) } as unknown as InputSource, canvas, () => watching)
  })
  afterEach(() => {
    sound.dispose()
    setHidden(false)
    vi.useRealTimers()
  })

  it('makes no context until the player enters', () => {
    sound.oneShot('catchSting')
    sound.frame(16, { x: 0, z: 0 }, 0, view)
    window.dispatchEvent(new Event('pointerup'))
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM' }))
    enter(false)
    expect(make).not.toHaveBeenCalled()
  })

  it.each([['a tap', () => enter(true)], ['a click', () => canvas.click()]])('starts on %s, once', (_, go) => {
    go()
    go()
    expect(make).toHaveBeenCalledTimes(1)
    expect(ctx.state).toBe('running')
  })

  it.each(['keydown', 'pointerup'])('starts on any %s for someone who only watches', (type) => {
    watching = true
    window.dispatchEvent(new Event(type))
    window.dispatchEvent(new Event(type))
    expect(make).toHaveBeenCalledTimes(1)
    expect(ctx.state).toBe('running')
  })

  it('is as loud as the player wants, at once and from the start', () => {
    settings.volume = 0.5
    enter(true)
    expect(volume()).toBe(0.5)
    settings.volume = 0.2
    expect(volume()).toBe(0.2)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM' }))
    settings.volume = 0.8
    expect(volume()).toBe(0)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM' }))
    expect(volume()).toBe(0.8)
  })

  it('stays silent once stopped', () => {
    enter(true)
    sound.frame(16, { x: 0, z: 0 }, 0, view)
    sound.stop()
    expect(volume()).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(ctx.state).toBe('suspended')
    window.dispatchEvent(new Event('pointerup'))
    setHidden(true)
    setHidden(false)
    enter(true)
    expect([volume(), ctx.state]).toEqual([0, 'suspended'])
  })

  it('does not start at all once stopped', () => {
    sound.stop()
    enter(true)
    expect(make).not.toHaveBeenCalled()
  })

  it('goes on without sound where there is none', () => {
    make.mockReturnValueOnce(null)
    enter(true)
    enter(true)
    sound.oneShot('breaker')
    sound.frame(16, { x: 0, z: 0 }, 0, view)
    expect(make).toHaveBeenCalledTimes(1)
  })

  it('sleeps with the page and fades back in', () => {
    enter(true)
    sound.frame(16, { x: 0, z: 0 }, 0, view)
    expect(volume()).toBe(0.8)
    setHidden(true)
    expect(volume()).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(ctx.state).toBe('suspended')
    setHidden(false)
    expect(ctx.state).toBe('running')
    expect(volume()).toBe(0.8)
  })

  it('takes the next touch to come back from an interruption', () => {
    enter(true)
    ctx.state = 'interrupted'
    window.dispatchEvent(new Event('pointerup'))
    expect(ctx.state).toBe('running')
  })

  it('mutes on M, also across a hidden page, but not while a name is typed', () => {
    enter(true)
    sound.frame(16, { x: 0, z: 0 }, 0, view)
    const field = document.body.appendChild(document.createElement('input'))
    field.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM', bubbles: true }))
    expect(volume()).toBe(0.8)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM' }))
    expect(volume()).toBe(0)
    setHidden(true)
    setHidden(false)
    sound.frame(16, { x: 0, z: 0 }, 0, view)
    expect(volume()).toBe(0)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM' }))
    expect(volume()).toBe(0.8)
    field.remove()
  })
})
