// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settings } from '../src/game/settings'
import { DesktopInput } from '../src/input/desktop'
import { isTouchDevice, TouchInput } from '../src/input/touch'
import { pickInput } from '../src/main'
import { BTN_CROUCH, BTN_FLASH, BTN_INTERACT, BTN_SPRINT, BTN_STRUGGLE } from '../src/sim/types'

const W = 1000
const H = 500
const PITCH_MAX = Math.round((85 / 90) * 16384)
const idle = { mx: 0, mz: 0, buttons: 0 }

let root: HTMLElement
let input: TouchInput

const layer = () => root.querySelector<HTMLElement>('#touch-layer')!
const button = (role: string) => root.querySelector<HTMLElement>(`[data-role="${role}"]`)!
const rotatePrompt = () => document.getElementById('rotate-prompt')

function fire(type: string, id: number, x: number, y: number, target: HTMLElement = layer(), time?: number) {
  const e = new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, bubbles: type !== 'pointerleave' })
  if (time !== undefined) Object.defineProperty(e, 'timeStamp', { value: time })
  target.dispatchEvent(e)
}
const down = (id: number, x: number, y: number, target?: HTMLElement) => fire('pointerdown', id, x, y, target)
const move = (id: number, x: number, y: number, time?: number) => fire('pointermove', id, x, y, layer(), time)
const up = (id: number, x: number, y: number, target?: HTMLElement) => fire('pointerup', id, x, y, target)
const tap = (role: string, id = 9) => {
  down(id, 900, 450, button(role))
  up(id, 900, 450, button(role))
}
const enter = () => {
  down(1, 500, 250)
  up(1, 500, 250)
}
const axes = () => {
  const { mx, mz, buttons } = input.sample(1)
  return { mx, mz, buttons }
}
const look = () => {
  const { yaw, pitch } = input.sample(1)
  return { yaw, pitch }
}
const resize = (width: number, height: number) => {
  window.innerWidth = width
  window.innerHeight = height
  window.dispatchEvent(new Event('resize'))
}

beforeEach(() => {
  vi.useFakeTimers()
  window.innerWidth = W
  window.innerHeight = H
  root = document.createElement('div')
  document.body.append(root)
  input = new TouchInput(root)
  enter()
})
afterEach(() => {
  input.dispose()
  root.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('TouchInput while held', () => {
  const presses = () => Array.from({ length: 6 }, () => (axes().buttons & BTN_STRUGGLE ? 1 : 0))

  it('takes a tap anywhere for a press, with either thumb, and a finger that stays for one', () => {
    let heard = 0
    input.onStruggle(() => heard++)
    input.setStruggling(true)
    down(1, 500, 400)
    expect(presses()).toEqual([1, 0, 0, 0, 0, 0])
    down(2, 200, 420)
    down(3, 800, 420)
    expect(presses()).toEqual([1, 0, 1, 0, 0, 0])
    expect(heard).toBe(3)
    input.setStruggling(false)
    up(1, 500, 400)
    expect(axes()).toEqual(idle)
  })

  it('takes them from somebody who has yet to enter, and even from a phone held upright, and they do not enter by it', () => {
    input.dispose()
    input = new TouchInput(root)
    const active = vi.fn()
    input.onActiveChange(active)
    resize(400, 800)
    expect(rotatePrompt()).not.toBeNull()
    input.setStruggling(true)
    expect(rotatePrompt()).toBeNull()
    for (let id = 1; id <= 2; id++) {
      down(id, 200, 400)
      up(id, 200, 400)
    }
    expect(presses()).toEqual([1, 0, 1, 0, 0, 0])
    expect([input.active, active.mock.calls.length]).toEqual([false, 0])
    input.setStruggling(false)
    expect(rotatePrompt()).not.toBeNull()
    resize(W, H)
    enter()
    expect(input.active).toBe(true)
  })

  it('puts every button away, lets go of the stick and has them standing', () => {
    tap('crouch')
    expect(axes().buttons).toBe(BTN_CROUCH)
    down(1, 100, 300)
    move(1, 100, 250)
    input.setStruggling(true)
    expect(axes()).toEqual(idle)
    for (const el of root.querySelectorAll('#touch-controls [data-role]')) expect(getComputedStyle(el).visibility).toBe('hidden')
    input.setStruggling(false)
    expect(axes()).toEqual(idle)
    expect(getComputedStyle(button('pause')).visibility).toBe('visible')
  })
})

describe('TouchInput stick', () => {
  it('maps deflection to mx and mz, with up as forward', () => {
    down(1, 100, 300)
    move(1, 100, 270)
    expect(axes()).toEqual({ ...idle, mz: 64 })
    move(1, 130, 300)
    expect(axes()).toEqual({ ...idle, mx: 64 })
    move(1, 100, 330)
    expect(axes()).toEqual({ ...idle, mz: -63 })
  })

  it('clamps at full deflection', () => {
    down(1, 100, 300)
    move(1, 100, 0)
    expect(axes().mz).toBe(127)
    move(1, -900, 300)
    expect(axes()).toMatchObject({ mx: -127, mz: 0 })
  })

  it('starts where the thumb lands and shows the ring only while held', () => {
    const ring = root.querySelector<HTMLElement>('#stick')!
    expect(ring.style.display).toBe('none')
    down(1, 200, 350)
    expect(ring.style.display).toBe('block')
    expect([ring.style.left, ring.style.top]).toEqual(['200px', '350px'])
    up(1, 200, 350)
    expect(ring.style.display).toBe('none')
  })

  it('zeroes on release', () => {
    down(1, 100, 300)
    move(1, 160, 240)
    up(1, 160, 240)
    expect(axes()).toEqual(idle)
  })

  it.each(['pointercancel', 'pointerleave', 'lostpointercapture'])('zeroes on %s', (type) => {
    down(1, 100, 300)
    move(1, 100, 0)
    fire(type, 1, 100, 0)
    expect(axes()).toEqual(idle)
    move(1, 100, 0)
    expect(axes()).toEqual(idle)
  })

  it('lets go when a finger that landed on a button is cancelled', () => {
    input.setInteractVisible(true)
    down(1, 900, 380, button('interact'))
    // Sliding off the button is not letting go of it.
    fire('pointerleave', 1, 900, 380, button('interact'))
    expect(axes().buttons).toBe(BTN_INTERACT)
    fire('pointercancel', 1, 900, 380, button('interact'))
    expect(axes().buttons).toBe(0)
  })

  it('zeroes when the window loses focus', () => {
    down(1, 100, 300)
    move(1, 100, 0)
    window.dispatchEvent(new Event('blur'))
    expect(axes()).toEqual(idle)
  })
})

describe('TouchInput with several fingers', () => {
  it('looks with a second finger while the first holds the stick, and never transfers the stick', () => {
    down(1, 100, 300)
    move(1, 100, 240)
    down(2, 700, 250)
    move(2, 710, 250, 1000)
    expect(axes().mz).toBe(127)
    const turned = look().yaw
    expect(turned).toBeGreaterThan(0)
    up(1, 100, 240)
    move(2, 710, 100, 2000)
    expect(axes()).toEqual(idle)
    expect(look().pitch).toBeGreaterThan(0)
  })

  it('does not let a second finger steal a role in use', () => {
    down(1, 100, 300)
    move(1, 100, 240)
    down(2, 200, 300)
    move(2, 260, 300)
    expect(axes()).toEqual({ ...idle, mz: 127 })
    up(2, 260, 300)
    expect(axes()).toEqual({ ...idle, mz: 127 })
    down(3, 700, 250)
    down(4, 800, 250)
    move(4, 900, 250)
    expect(look().yaw).toBe(0)
  })

  it('keeps the stick role when the finger crosses into the look half', () => {
    down(1, 390, 300)
    move(1, 600, 300)
    expect(axes().mx).toBe(127)
    expect(look().yaw).toBe(0)
  })
})

describe('TouchInput sprint', () => {
  const sprint = () => (axes().buttons & BTN_SPRINT) !== 0

  it('engages after 300 ms past 85 % and disengages when pulled back', () => {
    down(1, 100, 300)
    move(1, 100, 240)
    vi.advanceTimersByTime(299)
    expect(sprint()).toBe(false)
    vi.advanceTimersByTime(1)
    expect(sprint()).toBe(true)
    move(1, 100, 260)
    expect(sprint()).toBe(false)
  })

  it('restarts the clock if pulled back early, and stops on release', () => {
    down(1, 100, 300)
    move(1, 100, 240)
    vi.advanceTimersByTime(200)
    move(1, 100, 260)
    move(1, 100, 240)
    vi.advanceTimersByTime(200)
    expect(sprint()).toBe(false)
    vi.advanceTimersByTime(100)
    expect(sprint()).toBe(true)
    up(1, 100, 240)
    expect(sprint()).toBe(false)
  })

  it('never engages at 85 % or less', () => {
    down(1, 100, 300)
    move(1, 100, 249)
    vi.advanceTimersByTime(1000)
    expect(sprint()).toBe(false)
  })
})

describe('TouchInput look', () => {
  it('turns 0.004 rad per pixel when dragged slowly', () => {
    fire('pointerdown', 1, 600, 250, layer(), 0)
    move(1, 610, 240, 100)
    expect(look()).toEqual({
      yaw: Math.round((0.04 / (2 * Math.PI)) * 65536),
      pitch: Math.round((0.04 / (Math.PI / 2)) * 16384),
    })
  })

  it('accelerates a fast drag, by at most half again', () => {
    fire('pointerdown', 1, 600, 250, layer(), 0)
    move(1, 700, 250, 10)
    expect(look().yaw).toBe(Math.round((0.6 / (2 * Math.PI)) * 65536))
  })

  it('takes its sensitivity from the options', () => {
    input.dispose()
    input = new TouchInput(root, { lookSensitivity: 0.002 })
    enter()
    fire('pointerdown', 1, 600, 250, layer(), 0)
    move(1, 610, 250, 100)
    expect(look().yaw).toBe(Math.round((0.02 / (2 * Math.PI)) * 65536))
  })

  it('clamps pitch to ±85°', () => {
    down(1, 600, 250)
    move(1, 600, -5000)
    expect(look().pitch).toBe(PITCH_MAX)
    move(1, 600, 5000)
    expect(look().pitch).toBe(-PITCH_MAX)
  })

  it('faces the way it is told', () => {
    input.face(16384)
    expect(input.sample(7, 3)).toMatchObject({ seq: 7, viewTick: 3, yaw: 16384, pitch: 0 })
    expect(input.sample(8).viewTick).toBe(0)
  })
})

describe('TouchInput buttons', () => {
  it.each([
    ['crouch', BTN_CROUCH],
    ['flash', BTN_FLASH],
  ])('toggles %s on tap', (role, bit) => {
    tap(role)
    expect(axes().buttons).toBe(bit)
    tap(role)
    expect(axes().buttons).toBe(0)
  })

  it.each(['crouch', 'flash'])('does not toggle %s on a drag off it, a cancel, or a drag across it', (role) => {
    down(1, 900, 450, button(role))
    move(1, 800, 450)
    up(1, 800, 450)
    down(2, 900, 450, button(role))
    fire('pointercancel', 2, 900, 450)
    down(3, 700, 450)
    move(3, 900, 450)
    up(3, 900, 450, button(role))
    expect(axes().buttons).toBe(0)
  })

  it('does not turn the view from a button', () => {
    down(1, 900, 450, button('crouch'))
    move(1, 700, 300)
    expect(look()).toEqual({ yaw: 0, pitch: 0 })
  })

  it('hides interact until something is in reach, then holds it while pressed', () => {
    expect(button('interact').style.display).toBe('none')
    input.setInteractVisible(true)
    expect(button('interact').style.display).not.toBe('none')
    down(1, 900, 380, button('interact'))
    expect(axes().buttons).toBe(BTN_INTERACT)
    up(1, 900, 380)
    expect(axes().buttons).toBe(0)
    down(1, 900, 380, button('interact'))
    input.setInteractVisible(false)
    expect(button('interact').style.display).toBe('none')
    expect(axes().buttons).toBe(0)
  })

  it('reports a tap on interact that was over before anyone asked, once', () => {
    input.setInteractVisible(true)
    tap('interact')
    expect(axes().buttons).toBe(BTN_INTERACT)
    expect(axes().buttons).toBe(0)
    tap('interact')
    input.setInteractVisible(false)
    expect(axes().buttons).toBe(0)
  })

  it('fades the controls after 2 s without a touch', () => {
    const controls = root.querySelector<HTMLElement>('#touch-controls')!
    down(1, 100, 300)
    vi.advanceTimersByTime(5000)
    expect(controls.style.opacity).toBe('1')
    up(1, 100, 300)
    vi.advanceTimersByTime(1999)
    expect(controls.style.opacity).toBe('1')
    vi.advanceTimersByTime(1)
    // Times the 35 % of the idle outlines.
    expect(Number(controls.style.opacity) * 0.35).toBeCloseTo(0.25, 1)
    down(1, 100, 300)
    expect(controls.style.opacity).toBe('1')
  })
})

describe('TouchInput while watching', () => {
  it('hides the controls', () => {
    const controls = root.querySelector<HTMLElement>('#touch-controls')!
    input.setControlsVisible(false)
    expect(controls.style.visibility).toBe('hidden')
    input.setControlsVisible(true)
    expect(controls.style.visibility).toBe('visible')
  })
})

describe('TouchInput orientation', () => {
  it('zeroes input and asks to rotate in portrait, keeping the torch for later', () => {
    tap('flash')
    tap('crouch')
    down(1, 100, 300)
    move(1, 100, 240)
    vi.advanceTimersByTime(300)
    resize(H, W)
    expect(rotatePrompt()?.textContent).toContain('Rotate your phone')
    expect(axes()).toEqual(idle)
    down(2, 100, 300)
    move(2, 100, 0)
    expect(axes()).toEqual(idle)
    resize(W, H)
    expect(rotatePrompt()).toBeNull()
    expect(axes()).toEqual({ ...idle, buttons: BTN_FLASH | BTN_CROUCH })
  })

  it('asks to rotate when started in portrait', () => {
    input.dispose()
    window.innerWidth = H
    window.innerHeight = W
    input = new TouchInput(root)
    expect(rotatePrompt()).not.toBeNull()
  })
})

describe('TouchInput on a phone that does not turn its screen', () => {
  const stub = (lock?: () => Promise<void>) => {
    const fullscreen = vi.fn(async () => {})
    document.documentElement.requestFullscreen = fullscreen
    Object.defineProperty(window.screen, 'orientation', { value: { lock }, configurable: true })
    return fullscreen
  }
  afterEach(() => {
    delete (document.documentElement as Partial<HTMLElement>).requestFullscreen
    delete (window.screen as { orientation?: unknown }).orientation
  })

  it('turns it on a tap', async () => {
    const lock = vi.fn(async () => resize(W, H))
    const fullscreen = stub(lock)
    resize(H, W)
    expect(rotatePrompt()!.textContent).toBe('Rotate your phoneor turn on auto-rotate')
    rotatePrompt()!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(lock).toHaveBeenCalledWith('landscape')
    expect(fullscreen.mock.invocationCallOrder[0]).toBeLessThan(lock.mock.invocationCallOrder[0]!)
    expect(rotatePrompt()).toBeNull()
  })

  it.each([
    ['refused', () => stub(() => Promise.reject(new Error('no')))],
    ['missing', () => stub()],
    ['missing altogether', () => {}],
  ])('keeps asking when that is %s', async (_, prepare) => {
    prepare()
    resize(H, W)
    rotatePrompt()!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(rotatePrompt()).not.toBeNull()
  })
})

describe('TouchInput entering', () => {
  const fresh = () => {
    input.dispose()
    input = new TouchInput(root)
  }
  const stubFullscreen = (request: () => Promise<void>) => {
    document.documentElement.requestFullscreen = request
    return () => delete (document.documentElement as Partial<HTMLElement>).requestFullscreen
  }

  it('is inactive and ignores controls until a tap', () => {
    fresh()
    const seen: boolean[] = []
    input.onActiveChange((a) => seen.push(a))
    expect(input.active).toBe(false)
    expect(input.enterPrompt).toBe('Tap to enter')
    down(1, 100, 300)
    move(1, 100, 0)
    expect(axes()).toEqual(idle)
    up(1, 100, 0)
    expect(input.active).toBe(true)
    expect(seen).toEqual([true])
  })

  it('asks for fullscreen and a wake lock on the entering tap, and releases the lock on dispose', async () => {
    const release = vi.fn(async () => {})
    const request = vi.fn(async () => ({ release }))
    vi.stubGlobal('navigator', { wakeLock: { request } })
    const fullscreen = vi.fn(async () => {})
    const restore = stubFullscreen(fullscreen)
    fresh()
    enter()
    await vi.advanceTimersByTimeAsync(0)
    expect(fullscreen).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledWith('screen')
    input.dispose()
    expect(release).toHaveBeenCalledOnce()
    restore()
  })

  it('enters all the same when both are refused', async () => {
    vi.stubGlobal('navigator', { wakeLock: { request: () => Promise.reject(new Error('no')) } })
    const restore = stubFullscreen(() => Promise.reject(new Error('no')))
    fresh()
    enter()
    await vi.advanceTimersByTimeAsync(0)
    expect(input.active).toBe(true)
    restore()
  })

  it.each(['fullscreenchange', 'visibilitychange'])('goes back to the prompt on %s away', (type) => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    down(1, 100, 300)
    move(1, 100, 0)
    document.dispatchEvent(new Event(type))
    expect(input.active).toBe(false)
    expect(axes()).toEqual(idle)
    delete (document as { hidden?: boolean }).hidden
  })

  it('suppresses the context menu and removes itself on dispose', () => {
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    layer().dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)
    resize(H, W)
    input.dispose()
    expect(layer()).toBeNull()
    expect(rotatePrompt()).toBeNull()
  })
})

describe('isTouchDevice', () => {
  it.each([
    [{ maxTouchPoints: 5, coarse: true }, true],
    [{ maxTouchPoints: 10, coarse: false }, false],
    [{ maxTouchPoints: 0, coarse: true }, false],
    [{ maxTouchPoints: 0, coarse: false }, false],
  ])('%o is %s', (env, touch) => {
    expect(isTouchDevice(env)).toBe(touch)
  })
})

describe('pickInput', () => {
  const pick = (query: string) => {
    const picked = pickInput(root, document.createElement('canvas'), query)
    picked.dispose()
    return picked
  }

  it('follows the device, and ?touch=1 forces the touch controls', () => {
    input.dispose()
    expect(pick('')).toBeInstanceOf(DesktopInput)
    expect(pick('?touch=1')).toBeInstanceOf(TouchInput)
    vi.stubGlobal('navigator', { maxTouchPoints: 5 })
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    expect(pick('')).toBeInstanceOf(TouchInput)
  })
})

describe('TouchInput menu and map', () => {
  const paused = vi.fn()
  const map = vi.fn()
  beforeEach(() => {
    input.setMapShown(true)
    paused.mockClear()
    map.mockClear()
    input.onPause(paused)
    input.onMap(map)
  })

  it('opens the menu from its button without turning the view', () => {
    const before = look()
    down(5, 800, 30, button('pause'))
    move(5, 810, 40)
    up(5, 810, 40)
    expect(paused).toHaveBeenCalledOnce()
    expect(look()).toEqual(before)
  })

  it('takes a finger that slid off the button for no tap', () => {
    down(5, 800, 30, button('pause'))
    move(5, 700, 200)
    up(5, 700, 200)
    expect(paused).not.toHaveBeenCalled()
  })

  it('enlarges the map on a tap on it, and shrinks it from the same place', () => {
    tap('map')
    expect(button('map').classList).toContain('on')
    tap('map')
    expect(map.mock.calls).toEqual([[true], [false]])
  })

  it('also shrinks it on a tap on the large map, but goes on looking on a drag across it', () => {
    tap('map')
    const before = look()
    down(5, 500, 250)
    move(5, 560, 250)
    up(5, 560, 250)
    expect(look()).not.toEqual(before)
    expect(map).toHaveBeenCalledTimes(1)
    down(5, 900, 250)
    up(5, 900, 250)
    expect(map).toHaveBeenCalledTimes(1)
    down(5, 500, 250)
    up(5, 500, 250)
    expect(map).toHaveBeenLastCalledWith(false)
  })

  it('works while the other thumb walks', () => {
    down(1, 100, 300)
    move(1, 100, 240)
    tap('map', 2)
    expect(map).toHaveBeenCalledWith(true)
    expect(axes().mz).toBe(127)
  })

  it('stands still and looks nowhere while paused, and carries on after', () => {
    down(1, 100, 300)
    move(1, 100, 0)
    input.setPaused(true)
    expect(axes()).toEqual(idle)
    const before = look()
    down(2, 700, 200)
    move(2, 800, 200)
    up(2, 800, 200)
    expect(look()).toEqual(before)
    input.setPaused(false)
    down(3, 700, 200)
    move(3, 800, 200)
    expect(look()).not.toEqual(before)
  })

  it('answers a keyboard or a screen reader, and does not count a finger twice', () => {
    button('pause').dispatchEvent(new MouseEvent('click', { detail: 0, bubbles: true }))
    button('pause').dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    expect(paused).toHaveBeenCalledOnce()
  })

  it('has a map button only while there is a map', () => {
    tap('map')
    input.setMapShown(false)
    expect(map).toHaveBeenLastCalledWith(false)
    expect([button('map').style.display, button('map').classList.contains('on')]).toEqual(['none', false])
    input.setMapShown(true)
    expect(button('map').style.display).toBe('flex')
  })

  it('does not enlarge a map that went away under the finger', () => {
    down(5, 900, 30, button('map'))
    input.setMapShown(false)
    up(5, 900, 30)
    button('map').dispatchEvent(new MouseEvent('click', { detail: 0, bubbles: true }))
    input.setMapShown(true)
    expect(map).not.toHaveBeenCalled()
    expect(button('map').classList).not.toContain('on')
  })

  it('puts the large map away with the controls', () => {
    tap('map')
    input.setControlsVisible(false)
    expect(map).toHaveBeenLastCalledWith(false)
  })

  it('turns as fast as the player wants', () => {
    const drag = () => {
      const from = input.look.yaw
      down(5, 600, 200)
      fire('pointermove', 5, 610, 200, layer(), performance.now() + 1000)
      up(5, 610, 200)
      return input.look.yaw - from
    }
    const once = drag()
    settings.sensitivity = 2
    const twice = drag()
    settings.sensitivity = 1
    expect(twice).toBeCloseTo(2 * once)
  })
})

describe('the microphone button', () => {
  it('is there only while there is a microphone, and says whether it is live', () => {
    expect(button('mic').style.display).toBe('none')
    input.setMic(true)
    expect([button('mic').style.display, button('mic').classList.contains('on'), button('mic').getAttribute('aria-pressed')]).toEqual(['flex', true, 'true'])
    input.setMic(false)
    expect([button('mic').style.display, button('mic').classList.contains('on')]).toEqual(['flex', false])
    input.setMic(null)
    expect(button('mic').style.display).toBe('none')
  })

  it('mutes on a tap, and neither turns the view nor walks', () => {
    input.setMic(true)
    input.onMic = vi.fn()
    const before = look()
    tap('mic')
    expect(input.onMic).toHaveBeenCalledOnce()
    expect([look(), axes()]).toEqual([before, idle])
  })

  it('is left alone by a finger that strays, and by one that was on it when a scene began', () => {
    input.setMic(true)
    input.onMic = vi.fn()
    down(9, 700, 350, button('mic'))
    move(9, 760, 350)
    up(9, 760, 350, button('mic'))
    down(9, 700, 350, button('mic'))
    input.setStaged(true)
    up(9, 700, 350, button('mic'))
    expect(input.onMic).not.toHaveBeenCalled()
  })
})
