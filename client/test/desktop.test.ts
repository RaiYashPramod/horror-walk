// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settings } from '../src/game/settings'
import { DesktopInput } from '../src/input/desktop'
import { claimModal, releaseModal } from '../src/ui/modal'
import { BTN_CROUCH, BTN_FLASH, BTN_INTERACT, BTN_SPRINT } from '../src/sim/types'

let el: HTMLCanvasElement
let input: DesktopInput

const lockTo = (target: Element | null) => {
  Object.defineProperty(document, 'pointerLockElement', { value: target, configurable: true })
}
const setLocked = (locked: boolean) => {
  lockTo(locked ? el : null)
  document.dispatchEvent(new Event('pointerlockchange'))
}
const down = (code: string, repeat = false) => window.dispatchEvent(new KeyboardEvent('keydown', { code, repeat }))
const up = (code: string) => window.dispatchEvent(new KeyboardEvent('keyup', { code }))
const mouse = (movementX: number, movementY: number) =>
  document.dispatchEvent(new MouseEvent('mousemove', { movementX, movementY }))
const axes = () => {
  const { mx, mz, buttons } = input.sample(1)
  return { mx, mz, buttons }
}
const lit = { mx: 0, mz: 0, buttons: BTN_FLASH }
const idle = { mx: 0, mz: 0, buttons: 0 }

beforeEach(() => {
  el = document.createElement('canvas')
  document.body.append(el)
  input = new DesktopInput(el)
  setLocked(true)
})
afterEach(() => {
  input.dispose()
  el.remove()
  lockTo(null)
})

describe('DesktopInput keys', () => {
  it('maps WASD to axes', () => {
    down('KeyW')
    expect(axes()).toEqual({ ...idle, mz: 127 })
    down('KeyD')
    expect(axes()).toEqual({ ...idle, mx: 127, mz: 127 })
    up('KeyW')
    up('KeyD')
    expect(axes()).toEqual(idle)
    down('KeyS')
    down('KeyA')
    expect(axes()).toEqual({ ...idle, mx: -127, mz: -127 })
  })

  it.each([
    ['ShiftLeft', BTN_SPRINT],
    ['ControlLeft', BTN_CROUCH],
    ['KeyC', BTN_CROUCH],
    ['KeyE', BTN_INTERACT],
  ])('holds %s', (code, bit) => {
    down(code)
    expect(axes().buttons).toBe(bit)
    up(code)
    expect(axes().buttons).toBe(0)
  })

  it('reports a press of E that was over before anyone asked, once', () => {
    down('KeyE')
    up('KeyE')
    expect(axes().buttons).toBe(BTN_INTERACT)
    expect(axes().buttons).toBe(0)
  })

  it('leaves nothing behind when E was held', () => {
    down('KeyE')
    expect([axes().buttons, axes().buttons]).toEqual([BTN_INTERACT, BTN_INTERACT])
    down('KeyE', true)
    up('KeyE')
    expect(axes().buttons).toBe(0)
  })

  it('forgets a press of E that nobody asked about in time', () => {
    vi.useFakeTimers()
    down('KeyE')
    up('KeyE')
    vi.advanceTimersByTime(500)
    expect(axes().buttons).toBe(0)
    vi.useRealTimers()
  })

  it('toggles the flashlight on key-down only', () => {
    down('KeyF')
    expect(axes().buttons).toBe(BTN_FLASH)
    down('KeyF', true)
    up('KeyF')
    expect(axes().buttons).toBe(BTN_FLASH)
    down('KeyF')
    expect(axes().buttons).toBe(0)
  })

  it('carries the sequence number', () => {
    expect(input.sample(41).seq).toBe(41)
  })

  it('ignores keys and mouse while unlocked', () => {
    setLocked(false)
    down('KeyW')
    mouse(100, 100)
    expect(input.sample(1)).toMatchObject({ mz: 0, yaw: 0, pitch: 0 })
  })
})

describe('DesktopInput taking the pointer', () => {
  it('leaves it for as long as something else needs the click, from the menu too', () => {
    setLocked(false)
    el.requestPointerLock = vi.fn(async () => {})
    let busy = true
    input.beforeLock = () => busy
    el.click()
    input.resume()
    expect(el.requestPointerLock).not.toHaveBeenCalled()
    busy = false
    el.click()
    expect(el.requestPointerLock).toHaveBeenCalledOnce()
  })
})

describe('DesktopInput focus loss', () => {
  const holdEverything = () => ['KeyW', 'KeyD', 'ShiftLeft', 'KeyC', 'KeyE', 'KeyF'].forEach((c) => down(c))

  it('on blur zeroes everything but the flashlight, and reports unlocked', () => {
    const seen: boolean[] = []
    input.onActiveChange((l) => seen.push(l))
    holdEverything()
    window.dispatchEvent(new Event('blur'))
    expect(axes()).toEqual(lit)
    expect(seen).toEqual([false])
  })

  it('on pointer-lock loss zeroes everything but the flashlight, and does not resurrect keys on relock', () => {
    const seen: boolean[] = []
    input.onActiveChange((l) => seen.push(l))
    holdEverything()
    setLocked(false)
    expect(input.active).toBe(false)
    expect(axes()).toEqual(lit)
    setLocked(true)
    expect(input.active).toBe(true)
    expect(axes()).toEqual(lit)
    expect(seen).toEqual([false, true])
  })

  it.each(['MetaLeft', 'MetaRight'])('drops held keys when %s is released, since macOS sends no keyup for them', (meta) => {
    down('KeyF')
    down('KeyW')
    down(meta)
    up(meta)
    expect(axes()).toEqual(lit)
  })

  it('gives the pointer back on dispose, but only if it holds it', () => {
    const exit = vi.fn()
    document.exitPointerLock = exit
    input.dispose()
    expect(exit).toHaveBeenCalledOnce()
    setLocked(false)
    input.dispose()
    expect(exit).toHaveBeenCalledOnce()
  })

  it('asks for the lock on click, and survives a refusal or no support', async () => {
    setLocked(false)
    expect(() => el.click()).not.toThrow()
    const request = vi.fn(() => Promise.reject(new Error('refused')))
    el.requestPointerLock = request
    el.click()
    await Promise.resolve()
    expect(request).toHaveBeenCalledOnce()
  })
})

describe('DesktopInput look', () => {
  it('turns 0.0022 rad per pixel', () => {
    mouse(1000, -100)
    const { yaw, pitch } = input.sample(1)
    expect(yaw).toBe(Math.round((2.2 / (2 * Math.PI)) * 65536))
    expect(pitch).toBe(Math.round((0.22 / (Math.PI / 2)) * 16384))
  })

  it('wraps yaw both ways', () => {
    input.face(65535)
    expect(input.sample(1).yaw).toBe(65535)
    mouse(1, 0)
    expect(input.sample(2).yaw).toBe(22)
    input.face(0)
    mouse(-1, 0)
    expect(input.sample(3).yaw).toBe(65513)
    input.face(65535.7)
    expect(input.sample(4).yaw).toBe(0)
  })

  it('clamps pitch to ±85°', () => {
    const limit = Math.round((85 / 90) * 16384)
    mouse(0, -100000)
    expect(input.sample(1).pitch).toBe(limit)
    mouse(0, 100000)
    expect(input.sample(2).pitch).toBe(-limit)
  })

  it('stops listening after dispose', () => {
    input.dispose()
    down('KeyW')
    mouse(100, 0)
    expect(input.sample(1)).toMatchObject({ mz: 0, yaw: 0 })
  })
})

describe('DesktopInput menu and map', () => {
  const paused = vi.fn()
  const map = vi.fn()
  beforeEach(() => {
    input.setMapShown(true)
    paused.mockClear()
    map.mockClear()
    input.onPause(paused)
    input.onMap(map)
  })
  afterEach(() => vi.restoreAllMocks())

  it('asks for the menu when Esc has released the pointer, but not when the window was left', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    setLocked(false)
    expect(paused).toHaveBeenCalledOnce()
    setLocked(true)
    vi.mocked(document.hasFocus).mockReturnValue(false)
    setLocked(false)
    expect(paused).toHaveBeenCalledOnce()
  })

  it('gives the pointer back without asking for the menu when it is sent back, but for that once', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    document.exitPointerLock = vi.fn(() => setLocked(false))
    input.standBack()
    expect([input.active, paused.mock.calls.length]).toEqual([false, 0])
    input.standBack()
    setLocked(true)
    setLocked(false)
    expect(paused).toHaveBeenCalledOnce()
  })

  it('asks for the menu on Esc without the pointer', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    setLocked(false)
    down('Escape')
    down('Escape', true)
    expect(paused).toHaveBeenCalledOnce()
  })

  it('shows the large map while Tab is held, and keeps the focus where it is', () => {
    const e = new KeyboardEvent('keydown', { code: 'Tab', cancelable: true })
    window.dispatchEvent(e)
    down('Tab', true)
    expect(e.defaultPrevented).toBe(true)
    up('Tab')
    down('Tab')
    setLocked(false)
    expect(map.mock.calls).toEqual([[true], [false], [true], [false]])
  })

  it('leaves Tab to the browser without the pointer', () => {
    setLocked(false)
    const e = new KeyboardEvent('keydown', { code: 'Tab', cancelable: true })
    window.dispatchEvent(e)
    expect([e.defaultPrevented, map.mock.calls.length]).toEqual([false, 0])
  })

  it('has no large map without a map, and puts it away with it', () => {
    down('Tab')
    input.setMapShown(false)
    expect(map.mock.calls).toEqual([[true], [false]])
    down('Tab')
    expect(map).toHaveBeenCalledTimes(2)
  })

  it('takes a click on the game while paused for a wish to go on, and does not lock by itself', () => {
    setLocked(false)
    el.requestPointerLock = vi.fn(async () => {})
    const on = vi.fn()
    input.onUnpause(on)
    input.setPaused(true)
    el.click()
    expect(on).toHaveBeenCalledOnce()
    expect(el.requestPointerLock).not.toHaveBeenCalled()
    input.setPaused(false)
    el.click()
    expect(el.requestPointerLock).toHaveBeenCalledOnce()
  })

  it('does not take the pointer from a form', () => {
    setLocked(false)
    el.requestPointerLock = vi.fn(async () => {})
    const form = {}
    claimModal(form)
    el.click()
    expect(el.requestPointerLock).not.toHaveBeenCalled()
    releaseModal(form)
    el.click()
    expect(el.requestPointerLock).toHaveBeenCalledOnce()
  })

  it('lets go of a lock that arrives after the menu has opened', () => {
    setLocked(false)
    document.exitPointerLock = vi.fn()
    input.setPaused(true)
    setLocked(true)
    expect(document.exitPointerLock).toHaveBeenCalled()
    down('KeyW')
    expect([input.active, axes().mz]).toEqual([false, 0])
  })

  it('takes the pointer back on resume', () => {
    setLocked(false)
    el.requestPointerLock = vi.fn(async () => {})
    input.resume()
    expect(el.requestPointerLock).toHaveBeenCalledOnce()
  })

  it('turns as fast as the player wants', () => {
    mouse(100, 0)
    const once = input.look.yaw
    settings.sensitivity = 2
    mouse(100, 0)
    settings.sensitivity = 1
    expect(input.look.yaw).toBeCloseTo(3 * once)
  })
})
