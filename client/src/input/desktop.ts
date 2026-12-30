import { settings } from '../game/settings'
import { BTN_CROUCH, BTN_FLASH, BTN_INTERACT, BTN_SPRINT, BTN_STRUGGLE, type Input } from '../sim/types'
import { modalTaken, onModalChange } from '../ui/modal'
import { PointerHold } from './pointer'
import { Look, Mash, Press, type InputSource } from './source'

const RAD_PER_PIXEL = 0.0022
/** Up to here a drag is still a click. */
const CLICK_PX = 4
/** Whoever has turned this far by dragging knows how. */
const LEARNT_RAD = 0.5
export const DRAG_HINT = 'Mouse can’t be captured in this browser — hold the mouse button and drag to look'
const TRACE_MAX = 5

/**
 * Keyboard and mouse. They count while the pointer is locked or, in a browser that will not lock it, from the player's
 * first click on for as long as the page has the focus and no menu or form is up; the mouse then turns the view by dragging.
 */
export class DesktopInput implements InputSource {
  readonly enterPrompt = 'Click to enter\nEsc for the menu, hold Tab for the map'
  private readonly down = new Set<string>()
  private readonly listeners: ((active: boolean) => void)[] = []
  private readonly pauseListeners: (() => void)[] = []
  private readonly mapListeners: ((large: boolean) => void)[] = []
  private readonly unpauseListeners: (() => void)[] = []
  private paused = false
  private mapShown = false
  private mapLarge = false
  private readonly pointer: PointerHold
  /** Whether the player has clicked to come in. Matters only without the lock, which otherwise says so. */
  private entered = false
  /** Whether the page has lost the focus. Matters only without the lock. */
  private away = false
  /** The mouse button that turns the view, by its pointer, and where that was last. */
  private drag: { id: number; x: number; y: number; far: number } | null = null
  /** How far the player has turned that way. */
  private dragged = 0
  private wasActive = false
  /** What has become of the controls, newest last. For `?inputdebug=1`. */
  readonly trace: { at: number; what: string }[] = []
  /** What has reached the page at all. */
  readonly heard = { keys: 0, moves: 0 }
  private readonly abort = new AbortController()
  /** A toggle, not a held key, so it survives losing the pointer lock. */
  private flashlight = false
  readonly look = new Look()
  /** Asked before the pointer is taken. True if this click was needed for something else, for which the player needs the pointer. */
  beforeLock: () => boolean = () => false
  private readonly interact = new Press()
  private readonly mash = new Mash()
  private struggling = false
  private readonly struggleListeners: (() => void)[] = []

  constructor(private readonly el: HTMLElement) {
    const { signal } = this.abort

    this.pointer = new PointerHold(el, {
      changed: () => {
        // Asked for before the menu opened, and granted only now.
        if (this.pointer.locked && this.paused) return this.pointer.release()
        this.settle(true)
      },
      // Esc releases the pointer without telling the page. Losing the window does too, but asks for no menu.
      left: () => {
        if (document.hasFocus()) this.pause()
      },
      failed: (why) => this.note(`no lock: ${why}`),
    }, signal)
    onModalChange(() => this.settle(), signal)

    el.addEventListener('click', () => {
      if (this.paused) this.unpause()
      else if (!this.drag || this.drag.far <= CLICK_PX) this.enter()
      this.drag = null
    }, { signal })
    window.addEventListener(
      'blur',
      () => {
        this.away = !document.hasFocus()
        this.drag = null
        // No `release`: if it is the browser that takes the focus each time, the player would never get in.
        if (this.locked) document.exitPointerLock?.()
        this.letGo()
        if (this.pointer.free) this.settle()
        else this.emit(false)
      },
      { signal },
    )
    window.addEventListener('focus', () => this.back(), { signal })
    window.addEventListener('pointerdown', () => this.back(), { capture: true, signal })
    this.listenForDrags(el, signal)
    window.addEventListener(
      'keydown',
      (e) => {
        this.heard.keys++
        this.back()
        if (this.struggling && e.code === 'Space' && !(e.target instanceof HTMLInputElement)) {
          // Or it would press whatever button has the focus.
          e.preventDefault()
          if (!e.repeat) this.struggle()
          return
        }
        if (e.code === 'Tab' && document.activeElement === this.el) e.preventDefault()
        if (!this.active) {
          if (e.repeat) return
          if (e.code === 'Escape') this.pause()
          else if (this.pointer.waiting && !this.paused && !e.metaKey && !e.ctrlKey && e.code !== 'Tab' && !onControl(e)) this.enter()
          return
        }
        e.preventDefault()
        // Browsers release the pointer on Esc by themselves; this is for any that do not.
        if (e.code === 'Escape') {
          if (this.locked) document.exitPointerLock?.()
          else if (!e.repeat) this.pause()
          return
        }
        if (e.code === 'Tab' && this.mapShown) this.setMap(true)
        if (e.code === 'KeyF' && !e.repeat) this.flashlight = !this.flashlight
        if (e.code === 'KeyE' && !e.repeat) this.interact.down()
        this.down.add(e.code)
      },
      { signal },
    )
    window.addEventListener(
      'keyup',
      (e) => {
        if (e.code === 'Tab') this.setMap(false)
        // macOS sends no keyup for a key released while Cmd is held, so nothing held can be trusted after it.
        if (e.code === 'MetaLeft' || e.code === 'MetaRight') this.down.clear()
        else this.down.delete(e.code)
      },
      { signal },
    )
    document.addEventListener(
      'mousemove',
      (e) => {
        this.heard.moves++
        if (this.active && this.locked) this.turn(e.movementX, e.movementY)
      },
      { signal },
    )
  }

  get active(): boolean {
    return !this.paused && (this.locked || (this.pointer.free && this.entered && !this.away && !modalTaken()))
  }

  /** How to look around, until the player has done it, where that is not simply by moving the mouse. */
  get hint(): string | null {
    return this.pointer.free && this.dragged < LEARNT_RAD && this.active ? DRAG_HINT : null
  }

  /** For `?inputdebug=1`. */
  get report() {
    const { supported, locked, free, lastError } = this.pointer
    return { supported, locked, free, lastError, paused: this.paused, modal: modalTaken(), active: this.active }
  }

  private get locked(): boolean {
    return this.pointer.locked
  }

  onActiveChange(cb: (active: boolean) => void): void {
    this.listeners.push(cb)
  }

  onPause(cb: () => void): void {
    this.pauseListeners.push(cb)
  }

  onMap(cb: (large: boolean) => void): void {
    this.mapListeners.push(cb)
  }

  onUnpause(cb: () => void): void {
    this.unpauseListeners.push(cb)
  }

  /** Without the pointer, keys and mouse count for nothing; so while paused the player must not have it. */
  setPaused(paused: boolean): void {
    this.paused = paused
    if (paused) this.pointer.release()
    this.settle()
  }

  setMapShown(shown: boolean): void {
    this.mapShown = shown
    if (!shown) this.setMap(false)
  }

  setStruggling(on: boolean): void {
    this.struggling = on
    this.mash.clear()
    this.interact.clear()
  }

  onStruggle(cb: () => void): void {
    this.struggleListeners.push(cb)
  }

  resume(): void {
    this.enter()
  }

  standBack(): void {
    this.entered = false
    this.pointer.release()
    this.settle()
  }

  /** Whether the key with this `KeyboardEvent.code` is held. */
  held(code: string): boolean {
    return this.down.has(code)
  }

  /** Turns the view to `yaw`, `pitch` in protocol units. */
  face(yaw: number, pitch = 0): void {
    this.look.face(yaw, pitch)
  }

  sample(seq: number, viewTick = 0): Input {
    const any = (...codes: string[]) => codes.some((c) => this.down.has(c))
    const axis = (plus: string, minus: string) => (Number(any(plus)) - Number(any(minus))) * 127
    let buttons = this.flashlight ? BTN_FLASH : 0
    if (this.struggling) return this.look.input(seq, viewTick, 0, 0, buttons | (this.mash.take() ? BTN_STRUGGLE : 0))
    if (any('ShiftLeft', 'ShiftRight')) buttons |= BTN_SPRINT
    // C as well as Ctrl, because Ctrl+W closes the tab.
    if (any('ControlLeft', 'ControlRight', 'KeyC')) buttons |= BTN_CROUCH
    // `take` comes first, so that a held key does not leave its press behind.
    if (this.interact.take() || any('KeyE')) buttons |= BTN_INTERACT
    return this.look.input(seq, viewTick, axis('KeyD', 'KeyA'), axis('KeyW', 'KeyS'), buttons)
  }

  dispose(): void {
    this.abort.abort()
    this.entered = false
    this.letGo()
    this.pointer.dispose()
  }

  /** The player wants in, by a click or a key press of which this is still part. */
  private enter(): void {
    if (this.locked || this.paused || modalTaken()) return
    if (!this.pointer.free && this.beforeLock()) return this.note('click kept for the microphone')
    this.entered = true
    this.pointer.request()
    this.settle()
  }

  /** The page has the focus: it says so, or something has reached it that only then does. */
  private back(): void {
    if (!this.away) return
    this.away = false
    this.settle()
  }

  /** After anything that `active` depends on. Tells the game if that has changed, or in any case if `tell`. */
  private settle(tell = false): void {
    const { active } = this
    if (!active) {
      this.letGo()
      this.drag = null
    }
    this.note(this.state)
    if (tell || active !== this.wasActive) this.emit(active)
  }

  private get state(): string {
    const { pointer } = this
    if (this.paused) return 'menu'
    if (pointer.locked) return 'locked'
    if (modalTaken()) return 'form'
    if (pointer.free) return !this.entered ? 'free, not in' : this.away ? 'free, no focus' : 'free'
    return pointer.asking ? 'asked for the lock' : pointer.waiting ? 'waiting for a click' : 'out'
  }

  private note(what: string): void {
    if (this.trace.at(-1)?.what === what) return
    this.trace.push({ at: performance.now(), what })
    if (this.trace.length > TRACE_MAX) this.trace.shift()
  }

  /** Looking without the lock. */
  private listenForDrags(el: HTMLElement, signal: AbortSignal): void {
    const looking = () => this.active && !this.locked
    el.addEventListener('pointerdown', (e) => {
      this.drag = null
      if (!looking() || (e.button !== 0 && e.button !== 2)) return
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, far: 0 }
      try {
        el.setPointerCapture(e.pointerId)
      } catch {
        // Then it only ends at the edge of the window.
      }
    }, { signal })
    window.addEventListener('pointermove', (e) => {
      const { drag } = this
      if (!drag || e.pointerId !== drag.id || !e.buttons || !looking()) return
      const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y]
      drag.x = e.clientX
      drag.y = e.clientY
      drag.far += Math.hypot(dx, dy)
      this.dragged += this.turn(dx, dy)
    }, { signal })
    window.addEventListener('pointercancel', () => (this.drag = null), { signal })
    el.addEventListener('contextmenu', (e) => {
      if (looking()) e.preventDefault()
    }, { signal })
  }

  /** By a movement of the mouse, in pixels. Returns by how much, in radians. */
  private turn(dx: number, dy: number): number {
    if (this.struggling) return 0
    const gain = RAD_PER_PIXEL * settings.sensitivity
    this.look.turn(dx * gain, -dy * gain)
    return Math.hypot(dx, dy) * gain
  }

  private letGo(): void {
    this.setMap(false)
    this.down.clear()
    this.interact.clear()
  }

  private struggle(): void {
    this.mash.press()
    for (const cb of this.struggleListeners) cb()
  }

  private pause(): void {
    for (const cb of this.pauseListeners) cb()
  }

  private unpause(): void {
    for (const cb of this.unpauseListeners) cb()
  }

  private setMap(large: boolean): void {
    if (large === this.mapLarge) return
    this.mapLarge = large
    for (const cb of this.mapListeners) cb(large)
  }

  private emit(active: boolean): void {
    this.wasActive = active
    for (const cb of this.listeners) cb(active)
  }
}

/** Whether a key press is meant for a button or a field. */
const onControl = (e: Event) => e.target instanceof Element && e.target.closest('button, input') !== null
