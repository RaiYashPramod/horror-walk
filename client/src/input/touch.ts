import { settings } from '../game/settings'
import { BTN_CROUCH, BTN_FLASH, BTN_INTERACT, BTN_SPRINT, BTN_STRUGGLE, type Input } from '../sim/types'
import { createTouchLayer, setRotatePrompt, STICK_RADIUS, type TouchLayer } from '../ui/overlay'
import { MAP_LARGE } from '../ui/layout'
import { Look, Mash, Press, type InputSource } from './source'

/** The left part of the screen belongs to the move stick, the rest to looking. */
const STICK_ZONE = 0.4
const SPRINT_DEFLECTION = 0.85
const SPRINT_AFTER_MS = 300
const RAD_PER_PIXEL = 0.004
/** Extra turn for a fast drag: from none at `ACCEL_FROM` px/ms up to `ACCEL_MAX` at `ACCEL_FULL`. */
const ACCEL_FROM = 0.5
const ACCEL_FULL = 2
const ACCEL_MAX = 0.5
/** A finger that strays further than this from where it landed was not tapping. */
const TAP_SLOP = 24
/** Nor was one that stayed longer, where that matters. */
const TAP_MS = 300
const IDLE_MS = 2000
/** On top of the controls' own 35 %: about a quarter visible. */
const IDLE_OPACITY = '0.7'

/** `enter` is the tap that starts the game. */
type Role = 'stick' | 'look' | 'crouch' | 'interact' | 'flash' | 'mic' | 'pause' | 'map' | 'enter'

/** A finger keeps the role of where it landed until it lifts. */
interface Pointer {
  role: Role
  x0: number
  y0: number
  x: number
  y: number
  time: number
  /** When it landed. */
  since: number
  strayed: boolean
}

export function isTouchDevice(env: { maxTouchPoints: number; coarse: boolean }): boolean {
  // A laptop with a touch screen has touch points but a fine primary pointer.
  return env.maxTouchPoints > 0 && env.coarse
}

/** Floating move stick on the left, look drag on the right, buttons bottom-right. */
export class TouchInput implements InputSource {
  readonly enterPrompt = 'Tap to enter'
  private readonly ui: TouchLayer
  private readonly sensitivity: number
  private readonly abort = new AbortController()
  private readonly listeners: ((active: boolean) => void)[] = []
  private readonly pauseListeners: (() => void)[] = []
  private readonly mapListeners: ((large: boolean) => void)[] = []
  /** The player mutes the microphone, or no longer. */
  onMic: () => void = () => {}
  private readonly pointers = new Map<number, Pointer>()
  readonly look = new Look()
  private readonly interact = new Press()
  private readonly mash = new Mash()
  private struggling = false
  private readonly struggleListeners: (() => void)[] = []
  private entered = false
  private portrait = false
  private paused = false
  private mapShown = false
  private mapLarge = false
  private mx = 0
  private mz = 0
  private sprinting = false
  /** Toggles, so they survive rotating the phone or leaving the game. */
  private crouch = false
  private flashlight = false
  private sprintTimer: ReturnType<typeof setTimeout> | undefined
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private wakeLock: WakeLockSentinel | null = null

  constructor(root: HTMLElement, opts: { lookSensitivity?: number } = {}) {
    this.sensitivity = opts.lookSensitivity ?? RAD_PER_PIXEL
    this.ui = createTouchLayer()
    root.append(this.ui.layer)

    const { signal } = this.abort
    const { layer } = this.ui
    layer.addEventListener('pointerdown', (e) => this.down(e), { signal })
    layer.addEventListener('pointermove', (e) => this.move(e), { signal })
    layer.addEventListener('pointerup', (e) => this.up(e), { signal })
    layer.addEventListener('pointercancel', (e) => this.release(e.pointerId), { signal })
    // A finger that left the window, or one whose capture was taken away. Leaving a button is neither.
    for (const type of ['pointerleave', 'lostpointercapture'] as const) {
      layer.addEventListener(
        type,
        (e) => {
          if (e.target === layer) this.release(e.pointerId)
        },
        { signal },
      )
    }
    // A finger is dealt with above; this is for a keyboard or a screen reader, which click without one.
    for (const [el, act] of [[this.ui.pause, () => this.pause()], [this.ui.map, () => this.setMap(!this.mapLarge)], [this.ui.mic, () => this.onMic()]] as const) {
      el.addEventListener('click', (e) => {
        if (e.detail === 0 && !this.paused) act()
      }, { signal })
    }
    root.addEventListener('contextmenu', (e) => e.preventDefault(), { signal })
    window.addEventListener('blur', () => this.releaseAll(), { signal })
    window.addEventListener('resize', () => this.orient(), { signal })
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.leave()
      },
      { signal },
    )
    // Android's back gesture leaves fullscreen; the next tap brings it back.
    document.addEventListener(
      'fullscreenchange',
      () => {
        if (!document.fullscreenElement) this.leave()
      },
      { signal },
    )
    this.orient()
  }

  get active(): boolean {
    return this.entered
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

  setPaused(paused: boolean): void {
    this.paused = paused
    this.ui.controls.classList.toggle('paused', paused)
    if (paused) this.releaseAll()
  }

  /** Never: beside the menu, a touch is as likely a thumb come to rest as a wish to go on. */
  onUnpause(): void {}

  setMapShown(shown: boolean): void {
    this.mapShown = shown
    if (!shown) this.setMap(false)
    this.ui.map.style.display = shown ? 'flex' : 'none'
  }

  /** Every button goes. The whole screen is the target then: whoever misses the ring by a little is still hammering. */
  setStruggling(on: boolean): void {
    this.struggling = on
    this.mash.clear()
    this.ui.controls.classList.toggle('struggling', on)
    this.askToTurn()
    if (!on) return
    this.releaseAll()
    this.setMap(false)
    // They are on their feet, and will want to run.
    this.setToggle(this.ui.crouch, (this.crouch = false))
  }

  onStruggle(cb: () => void): void {
    this.struggleListeners.push(cb)
  }

  /** Nothing to do: the player never left. */
  resume(): void {}

  standBack(): void {
    this.leave()
  }

  face(yaw: number, pitch = 0): void {
    this.look.face(yaw, pitch)
  }

  sample(seq: number, viewTick = 0): Input {
    let buttons = this.flashlight ? BTN_FLASH : 0
    if (this.struggling) return this.look.input(seq, viewTick, 0, 0, buttons | (this.mash.take() ? BTN_STRUGGLE : 0))
    if (this.portrait) return this.look.input(seq, viewTick, 0, 0, 0)
    if (this.crouch) buttons |= BTN_CROUCH
    if (this.sprinting) buttons |= BTN_SPRINT
    if (this.interact.take()) buttons |= BTN_INTERACT
    for (const p of this.pointers.values()) if (p.role === 'interact') buttons |= BTN_INTERACT
    return this.look.input(seq, viewTick, this.mx, this.mz, buttons)
  }

  /** The interact button is only there while something is in reach. */
  setInteractVisible(visible: boolean): void {
    this.ui.interact.style.display = visible ? 'flex' : 'none'
    if (visible) return
    this.interact.clear()
    for (const [id, p] of this.pointers) if (p.role === 'interact') this.release(id)
  }

  /** Null while there is no microphone; else whether it is live. */
  setMic(live: boolean | null): void {
    const { mic } = this.ui
    mic.style.display = live === null ? 'none' : 'flex'
    this.setToggle(mic, live === true)
    mic.setAttribute('aria-pressed', String(live === true))
  }

  /** Off while there is nothing to control, but for the pause button and the microphone's. The screen still takes touches. */
  setControlsVisible(visible: boolean): void {
    if (!visible) this.setMap(false)
    this.ui.controls.style.visibility = visible ? 'visible' : 'hidden'
  }

  /** While a scene has the whole screen not even those two are there. */
  setStaged(staged: boolean): void {
    this.ui.controls.classList.toggle('staged', staged)
    if (!staged) return
    // A finger that was on it already must not open the menu by lifting.
    for (const [id, p] of this.pointers) if (p.role === 'pause' || p.role === 'mic') this.release(id)
  }

  dispose(): void {
    this.abort.abort()
    this.releaseAll()
    clearTimeout(this.idleTimer)
    this.dropWakeLock()
    setRotatePrompt(false)
    this.ui.layer.remove()
  }

  private down(e: PointerEvent): void {
    e.preventDefault()
    // Whatever else a tap would mean, even the one that enters the game: there are four seconds.
    if (this.struggling) {
      this.mash.press()
      for (const cb of this.struggleListeners) cb()
      return
    }
    if (this.portrait || this.paused || this.pointers.has(e.pointerId)) return
    const role = this.entered ? this.roleAt(e) : 'enter'
    for (const p of this.pointers.values()) if (p.role === role) return
    const { clientX: x, clientY: y } = e
    this.pointers.set(e.pointerId, { role, x0: x, y0: y, x, y, time: e.timeStamp, since: e.timeStamp, strayed: false })
    // Keeps the finger's events coming here wherever it goes.
    try {
      this.ui.layer.setPointerCapture?.(e.pointerId)
    } catch {
      // Thrown if the pointer is already gone, as a synthetic one is.
    }

    clearTimeout(this.idleTimer)
    this.ui.controls.style.opacity = '1'
    if (role === 'interact') this.interact.down()
    if (role === 'stick') {
      const { stick } = this.ui
      stick.style.left = `${x}px`
      stick.style.top = `${y}px`
      stick.style.display = 'block'
      this.deflect(0, 0)
    }
  }

  private move(e: PointerEvent): void {
    const p = this.pointers.get(e.pointerId)
    if (!p) return
    const { clientX: x, clientY: y } = e
    if (Math.hypot(x - p.x0, y - p.y0) > TAP_SLOP) p.strayed = true
    if (p.role === 'stick') this.deflect(x - p.x0, y - p.y0)
    else if (p.role === 'look') {
      const dx = x - p.x
      const dy = y - p.y
      // Speed rather than distance per event, so the feel does not change with the frame rate.
      const speed = Math.hypot(dx, dy) / Math.max(e.timeStamp - p.time, 8)
      const boost = Math.min(Math.max((speed - ACCEL_FROM) / (ACCEL_FULL - ACCEL_FROM), 0), 1)
      const gain = this.sensitivity * settings.sensitivity * (1 + ACCEL_MAX * boost)
      this.look.turn(dx * gain, -dy * gain)
    }
    p.x = x
    p.y = y
    p.time = e.timeStamp
  }

  private up(e: PointerEvent): void {
    this.move(e)
    const p = this.pointers.get(e.pointerId)
    if (!p) return
    if (!p.strayed && p.role === 'crouch') this.setToggle(this.ui.crouch, (this.crouch = !this.crouch))
    if (!p.strayed && p.role === 'flash') this.setToggle(this.ui.flash, (this.flashlight = !this.flashlight))
    this.release(e.pointerId)
    if (!p.strayed && p.role === 'pause') this.pause()
    if (!p.strayed && p.role === 'mic') this.onMic()
    if (!p.strayed && (p.role === 'map' || (this.mapLarge && this.tappedMap(p, e.timeStamp)))) this.setMap(!this.mapLarge)
    // On touch, browsers grant fullscreen on the finger lifting, not landing.
    if (p.role === 'enter') this.enter()
  }

  /** Whether a finger that is off the glass again had only tapped the enlarged map, rather than looked or walked. */
  private tappedMap({ role, x, y, since }: Pointer, now: number): boolean {
    if ((role !== 'look' && role !== 'stick') || now - since > TAP_MS) return false
    const half = (MAP_LARGE * Math.min(window.innerWidth, window.innerHeight)) / 2
    return Math.max(Math.abs(x - window.innerWidth / 2), Math.abs(y - window.innerHeight / 2)) <= half
  }

  private pause(): void {
    for (const cb of this.pauseListeners) cb()
  }

  private setMap(large: boolean): void {
    // A finger may lift from the button after the map has gone.
    if (large === this.mapLarge || (large && !this.mapShown)) return
    this.mapLarge = large
    this.setToggle(this.ui.map, large)
    this.ui.map.setAttribute('aria-pressed', String(large))
    for (const cb of this.mapListeners) cb(large)
  }

  private roleAt(e: PointerEvent): Role {
    const button = (e.target as Element).closest<HTMLElement>('[data-role]')
    if (button) return button.dataset.role as Role
    return e.clientX < window.innerWidth * STICK_ZONE ? 'stick' : 'look'
  }

  /** `dx`, `dy` are pixels from where the thumb landed. */
  private deflect(dx: number, dy: number): void {
    const length = Math.hypot(dx, dy)
    const scale = length > STICK_RADIUS ? STICK_RADIUS / length : 1
    const x = dx * scale
    const y = dy * scale
    // `|| 0` turns -0 into 0.
    this.mx = Math.round((x / STICK_RADIUS) * 127) || 0
    this.mz = Math.round((-y / STICK_RADIUS) * 127) || 0
    this.ui.knob.style.transform = `translate(${x}px, ${y}px)`

    if (length <= STICK_RADIUS * SPRINT_DEFLECTION) this.stopSprint()
    else this.sprintTimer ??= setTimeout(() => this.setToggle(this.ui.stick, (this.sprinting = true)), SPRINT_AFTER_MS)
  }

  private stopSprint(): void {
    clearTimeout(this.sprintTimer)
    this.sprintTimer = undefined
    this.setToggle(this.ui.stick, (this.sprinting = false))
  }

  private setToggle(el: HTMLElement, on: boolean): void {
    el.classList.toggle('on', on)
  }

  private release(id: number): void {
    const p = this.pointers.get(id)
    if (!p) return
    this.pointers.delete(id)
    if (p.role === 'stick') {
      this.mx = this.mz = 0
      this.stopSprint()
      this.ui.stick.style.display = 'none'
    }
    if (!this.pointers.size) this.rest()
  }

  private releaseAll(): void {
    this.interact.clear()
    for (const id of this.pointers.keys()) this.release(id)
  }

  /** Fades the controls once they have been left alone. */
  private rest(): void {
    clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => (this.ui.controls.style.opacity = IDLE_OPACITY), IDLE_MS)
  }

  private orient(): void {
    const portrait = window.innerHeight > window.innerWidth
    if (portrait === this.portrait) return
    this.portrait = portrait
    if (portrait) this.releaseAll()
    this.askToTurn()
  }

  /** Not while they are held: it would take the taps. */
  private askToTurn(): void {
    setRotatePrompt(this.portrait && !this.struggling, () => void this.turnScreen())
  }

  /** Turns the picture for a phone that does not turn it by itself. Only possible in fullscreen, and not on iPhones. */
  private async turnScreen(): Promise<void> {
    try {
      await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })
      const orientation = window.screen.orientation as (ScreenOrientation & { lock?(to: 'landscape'): Promise<void> }) | undefined
      await orientation?.lock?.('landscape')
    } catch {
      // Refused. The panel stays, and says what else to do.
    }
  }

  private enter(): void {
    this.setActive(true)
    // iPhone Safari has no element fullscreen, and a browser may refuse either of these.
    const full = document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }) as Promise<void> | undefined
    full?.catch(() => {})
    void this.holdWakeLock()
  }

  private leave(): void {
    this.releaseAll()
    this.dropWakeLock()
    this.setActive(false)
  }

  private setActive(active: boolean): void {
    if (this.entered === active) return
    this.entered = active
    this.ui.controls.style.display = active ? 'block' : 'none'
    for (const cb of this.listeners) cb(active)
  }

  /** Keeps the screen on. Only secure contexts have it, so not plain HTTP over the LAN. */
  private async holdWakeLock(): Promise<void> {
    try {
      const lock = await navigator.wakeLock?.request('screen')
      if (!lock) return
      // The player may have left while we were asking.
      if (this.entered && !this.abort.signal.aborted && !this.wakeLock) this.wakeLock = lock
      else await lock.release()
    } catch {
      // Refused, for instance on low battery.
    }
  }

  private dropWakeLock(): void {
    this.wakeLock?.release().catch(() => {})
    this.wakeLock = null
  }
}
