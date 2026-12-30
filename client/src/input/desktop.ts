import { settings } from '../game/settings'
import { BTN_CROUCH, BTN_FLASH, BTN_INTERACT, BTN_SPRINT, BTN_STRUGGLE, type Input } from '../sim/types'
import { modalTaken } from '../ui/modal'
import { Look, Mash, Press, type InputSource } from './source'

const RAD_PER_PIXEL = 0.0022

/** Keyboard and pointer-locked mouse. Keys and mouse only count while the pointer is locked. */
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
  private standingBack = false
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

    el.addEventListener('click', () => (this.paused ? this.unpause() : this.requestLock()), { signal })
    document.addEventListener(
      'pointerlockchange',
      () => {
        // Asked for before the menu opened, and granted only now.
        if (this.locked && this.paused) {
          document.exitPointerLock?.()
          return
        }
        if (!this.active) {
          this.letGo()
          // Esc releases the pointer without telling the page. Losing the window does too, but asks for no menu.
          if (document.hasFocus() && !this.standingBack) this.pause()
        }
        this.standingBack = false
        this.emit(this.active)
      },
      { signal },
    )
    window.addEventListener(
      'blur',
      () => {
        if (this.active) document.exitPointerLock?.()
        this.letGo()
        this.emit(false)
      },
      { signal },
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (this.struggling && e.code === 'Space' && !(e.target instanceof HTMLInputElement)) {
          // Or it would press whatever button has the focus.
          e.preventDefault()
          if (!e.repeat) this.struggle()
          return
        }
        if (e.code === 'Tab' && document.activeElement === this.el) e.preventDefault()
        if (!this.active) {
          if (e.code === 'Escape' && !e.repeat) this.pause()
          return
        }
        e.preventDefault()
        // Browsers release the pointer on Esc by themselves; this is for any that do not.
        if (e.code === 'Escape') document.exitPointerLock?.()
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
        if (!this.active || this.struggling) return
        const gain = RAD_PER_PIXEL * settings.sensitivity
        this.look.turn(e.movementX * gain, -e.movementY * gain)
      },
      { signal },
    )
  }

  get active(): boolean {
    return this.locked && !this.paused
  }

  private get locked(): boolean {
    return document.pointerLockElement === this.el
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
    if (paused && this.locked) document.exitPointerLock?.()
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
    this.requestLock()
  }

  standBack(): void {
    if (!this.locked || this.standingBack) return
    this.standingBack = true
    document.exitPointerLock?.()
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
    this.letGo()
    if (this.locked) document.exitPointerLock?.()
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
    for (const cb of this.listeners) cb(active)
  }

  private requestLock(): void {
    if (this.locked || this.paused || modalTaken() || this.beforeLock()) return
    // Missing on some mobile browsers; refused (as a rejected promise) if clicked too soon after Esc.
    const request = this.el.requestPointerLock?.() as Promise<void> | undefined
    request?.catch(() => {})
  }
}
