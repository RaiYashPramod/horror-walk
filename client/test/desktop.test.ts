// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settings } from '../src/game/settings'
import { InputDebug } from '../src/input/debug'
import { DesktopInput, DRAG_HINT } from '../src/input/desktop'
import { claimModal, releaseModal } from '../src/ui/modal'
import { BTN_CROUCH, BTN_FLASH, BTN_INTERACT, BTN_SPRINT, BTN_STRUGGLE } from '../src/sim/types'
import { FakePointer, type LockMode } from './fakePointer'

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

describe('DesktopInput while held', () => {
  const presses = () => Array.from({ length: 8 }, () => (axes().buttons & BTN_STRUGGLE ? 1 : 0))
  let heard: number
  beforeEach(() => {
    heard = 0
    input.onStruggle(() => heard++)
  })

  it('reports each press of the space bar as one, up again after each, and nothing of a held key', () => {
    down('Space')
    expect([presses().includes(1), heard]).toEqual([false, 0])
    input.setStruggling(true)
    down('Space')
    for (let i = 0; i < 20; i++) down('Space', true)
    expect(presses()).toEqual([1, 0, 0, 0, 0, 0, 0, 0])
    // Two between two samples, as a fast hand has now and then.
    for (let i = 0; i < 2; i++) down('Space')
    expect(presses()).toEqual([1, 0, 1, 0, 0, 0, 0, 0])
    expect(heard).toBe(3)
    input.setStruggling(false)
    expect(presses()).not.toContain(1)
  })

  it('moves neither the player nor the view, and lets them go on where they were', () => {
    down('KeyW')
    down('ShiftLeft')
    down('KeyF')
    input.setStruggling(true)
    mouse(300, 50)
    expect(input.sample(1)).toMatchObject({ ...lit, yaw: 0, pitch: 0 })
    input.setStruggling(false)
    expect(axes()).toEqual({ mx: 0, mz: 127, buttons: BTN_FLASH | BTN_SPRINT })
  })

  it('counts without the pointer too, and does not press the button that has the focus', () => {
    setLocked(false)
    input.setStruggling(true)
    const e = new KeyboardEvent('keydown', { code: 'Space', cancelable: true })
    window.dispatchEvent(e)
    expect([e.defaultPrevented, presses()[0]]).toEqual([true, 1])
  })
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
    const request = vi.fn(() => Promise.reject(new Error('refused')))
    el.requestPointerLock = request
    el.click()
    await Promise.resolve()
    expect(request).toHaveBeenCalledOnce()
    Reflect.deleteProperty(el, 'requestPointerLock')
    expect(() => el.click()).not.toThrow()
  })
})

describe('DesktopInput and a browser that is not generous with the pointer', () => {
  let pointer: FakePointer
  const paused = vi.fn()
  const start = (mode: LockMode) => {
    input.dispose()
    lockTo(null)
    pointer = new FakePointer(el, mode)
    input = new DesktopInput(el)
    input.onPause(paused)
  }
  /** For promises to come true, and then for so long. */
  const wait = async (ms = 0) => {
    for (let i = 0; i < 4; i++) await Promise.resolve()
    vi.advanceTimersByTime(ms)
    for (let i = 0; i < 4; i++) await Promise.resolve()
  }
  const point = (type: string, clientX: number, clientY: number, button = 0, buttons = type === 'pointerup' ? 0 : button === 2 ? 2 : 1) =>
    el.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX, clientY, button, buttons, bubbles: true, cancelable: true }))
  const drag = (dx: number, dy: number, button = 0) => {
    point('pointerdown', 100, 100, button)
    point('pointermove', 100 + dx / 2, 100 + dy / 2, button)
    point('pointermove', 100 + dx, 100 + dy, button)
    point('pointerup', 100 + dx, 100 + dy, button)
    if (!button) el.click()
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: 10_000 })
    paused.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('looks around by dragging with either button, as far as with the lock, and only then', async () => {
    start('NotSupportedError')
    el.click()
    await wait()
    expect([input.active, input.hint]).toEqual([true, DRAG_HINT])
    mouse(500, 0)
    point('pointermove', 300, 300, 0, 0)
    expect(input.look.yaw).toBe(0)
    drag(100, -50)
    expect([input.look.yaw, input.look.pitch]).toEqual([expect.closeTo(0.22), expect.closeTo(0.11)])
    drag(100, 0, 2)
    expect(input.look.yaw).toBeCloseTo(0.44)
    point('pointermove', 500, 100, 0, 0)
    expect(input.look.yaw).toBeCloseTo(0.44)
    // Learnt.
    drag(100, 0)
    expect([input.active, input.hint]).toEqual([true, null])
    const menu = new MouseEvent('contextmenu', { cancelable: true })
    el.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)
  })

  it('has all keys without the lock, and none in the menu, in a form or in another window', async () => {
    start('missing')
    expect(input.active).toBe(false)
    el.click()
    expect(input.report).toMatchObject({ active: true, free: true, supported: false, lastError: 'Missing' })
    const walks = () => {
      down('KeyW')
      const { mz } = axes()
      up('KeyW')
      return mz > 0
    }
    expect(walks()).toBe(true)
    down('KeyW')
    down('Escape')
    expect(paused).toHaveBeenCalledOnce()
    input.setPaused(true)
    expect([axes(), walks()]).toEqual([idle, false])
    input.setPaused(false)
    input.resume()
    expect(walks()).toBe(true)

    const heard: boolean[] = []
    input.onActiveChange((active) => heard.push(active))
    const form = {}
    claimModal(form)
    expect(walks()).toBe(false)
    releaseModal(form)
    expect([walks(), heard]).toEqual([true, [false, true]])

    vi.mocked(document.hasFocus).mockReturnValue(false)
    window.dispatchEvent(new Event('blur'))
    expect([input.active, input.hint]).toEqual([false, null])
    window.dispatchEvent(new Event('focus'))
    expect(input.active).toBe(true)
    // Sent back, it takes a click.
    input.standBack()
    expect(walks()).toBe(false)
    el.click()
    expect(walks()).toBe(true)
  })

  it('waits for a click or a key where it was too soon after Esc, and does not give up on the lock', async () => {
    start('grants')
    el.click()
    await wait(1000)
    pointer.esc()
    expect(paused).toHaveBeenCalledOnce()
    await wait(300)
    input.resume()
    await wait(300)
    expect(input.report).toMatchObject({ active: false, free: false, lastError: 'SecurityError' })
    down('ShiftLeft')
    await wait(1000)
    expect([input.active, pointer.asked]).toEqual([false, 3])
    down('KeyW')
    expect(input.report).toMatchObject({ active: true, locked: true, free: false })
  })

  it('does not take the refusal of a menu closed with Esc for an answer', async () => {
    start('NotAllowedError')
    window.addEventListener('keydown', () => input.resume(), { once: true, capture: true })
    down('Escape')
    await wait()
    expect(input.report).toMatchObject({ active: false, free: false })
    el.click()
    await wait()
    expect(input.report).toMatchObject({ active: true, free: true })
  })

  it('has the lock back if a later click gets it, and stops asking after three refusals', async () => {
    start('WrongDocumentError')
    el.click()
    await wait()
    expect(input.report.free).toBe(true)
    // Not a click, but the end of a look around.
    drag(50, 0)
    expect(pointer.asked).toBe(1)
    pointer.be('grants')
    el.click()
    expect(input.report).toMatchObject({ active: true, locked: true, free: false })

    start('SecurityError')
    for (let i = 0; i < 5; i++) {
      el.click()
      await wait()
      expect(input.active).toBe(true)
    }
    expect(pointer.asked).toBe(3)
  })

  it.each<LockMode>(['releases', 'blurs'])('goes on without the lock that is taken away at once, asks for no menu, and tries it once more: %s', async (mode) => {
    start(mode)
    for (let i = 0; i < 4; i++) {
      el.click()
      await wait(1600)
      expect(input.report).toMatchObject({ active: true, locked: false, free: true, lastError: 'ReleasedAfter50ms' })
    }
    expect([pointer.asked, paused.mock.calls.length]).toEqual([2, 0])
  })

  it.each<LockMode>(['silent', 'hangs'])('does not wait long for an answer: %s', async (mode) => {
    start(mode)
    el.click()
    await wait(399)
    expect(input.active).toBe(false)
    await wait(1)
    expect(input.report).toMatchObject({ active: true, free: true, lastError: 'NoAnswer' })
    // But takes one that comes late.
    pointer.lock(el)
    expect(input.report).toMatchObject({ active: true, locked: true, free: false })
  })

  it('says how it all stands, in the corner and once per change in the console', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    start('SecurityError')
    const debug = new InputDebug(input, () => ({ permission: 'prompt', request: 'no answer yet' }))
    const text = () => document.getElementById('input-debug')!.textContent
    expect(text()).toContain('pointer lock supported: yes\nlocked: no')
    el.click()
    await wait()
    debug.update()
    debug.update()
    down('KeyW')
    debug.update()
    for (const part of ['free pointer: yes', 'last lock error: SecurityError', 'mic permission: prompt', 'mic request: no answer yet', 'focus: yes', 'keys heard: 1', '0.00 s  no lock: SecurityError']) {
      expect(text()).toContain(part)
    }
    expect(info).toHaveBeenCalledTimes(2)
    expect(info.mock.lastCall![0]).toMatch(/^\[input\] /)
    debug.dispose()
    expect(document.getElementById('input-debug')).toBeNull()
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
