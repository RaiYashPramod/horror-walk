/** Starts the sound when the browser allows it, and puts it to sleep with the page. Everything before is silence. */
import { settings } from '../game/settings'
import type { Vec2 } from '../sim/types'
import type { InputSource } from '../input/source'
import { exposeMeters } from './debug'
import { AudioEngine, type AudioView, type EngineOptions, type OneShot } from './engine'

const HIDE_FADE_S = 0.12
const RETURN_FADE_S = 1.6
const MUTE_FADE_S = 0.06

function makeContext(): AudioContext | null {
  const w = window as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
  const Context = w.AudioContext ?? w.webkitAudioContext
  try {
    return Context ? new Context() : null
  } catch {
    // Some browsers allow only a few at a time. The game goes on without.
    return null
  }
}

export class Sound {
  /** The sound has begun, on a click or a tap; `voices` is where the players' go. */
  onStart: (ctx: AudioContext, voices: AudioNode) => void = () => {}
  private engine: AudioEngine | null = null
  private ctx: AudioContext | null = null
  private failed = false
  private stopped = false
  private muted = false
  private readonly abort = new AbortController()
  private sleep: ReturnType<typeof setTimeout> | undefined
  private closeMeters: (() => void) | undefined
  private readonly forget = settings.onChange(() => this.engine?.setVolume(settings.volume))

  constructor(private readonly opts: EngineOptions, private readonly newContext: () => AudioContext | null = makeContext) {}

  /**
   * Starts on the click or tap with which `input` lets the player in. `canvas` is what a mouse clicks for that. While
   * `watching`, when there is nothing to be let in to, any key or touch will do.
   */
  startWith(input: InputSource, canvas: HTMLElement, watching: () => boolean = () => false): void {
    const { signal } = this.abort
    // The pointer lock arrives after the click that asked for it, which is too late for Safari.
    canvas.addEventListener('click', () => this.start(), { signal })
    input.onActiveChange((active) => {
      if (active) this.start()
    })
    // A phone call or the lock screen stops the sound, and only another touch may bring it back.
    for (const type of ['pointerup', 'keydown'] as const) {
      window.addEventListener(type, () => (watching() ? this.start() : this.wake()), { signal })
    }
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyM' && !e.repeat && !(e.target instanceof HTMLInputElement)) this.setMuted(!this.muted)
    }, { signal })
    document.addEventListener('visibilitychange', () => (document.hidden ? this.hide() : this.show()), { signal })
  }

  frame(dtMs: number, ear: Vec2, yaw: number, view: AudioView): void {
    this.engine?.setListener(ear, yaw)
    this.engine?.update(dtMs, view)
  }

  readonly oneShot = (kind: OneShot, at?: Vec2, into?: number): void => this.engine?.oneShot(kind, at, into)

  /** Silence, and nothing starts it again. */
  stop(): void {
    this.stopped = true
    this.hide()
  }

  dispose(): void {
    this.abort.abort()
    this.forget()
    clearTimeout(this.sleep)
    this.closeMeters?.()
    this.engine = null
    this.failed = true
    void this.ctx?.close().catch(() => {})
  }

  private start(): void {
    if (this.stopped) return
    if (this.engine || this.failed) {
      this.wake()
      return
    }
    this.ctx = this.newContext()
    try {
      this.engine = this.ctx && new AudioEngine(this.ctx, this.opts)
    } catch (e) {
      console.warn('No sound:', e)
    }
    this.failed = !this.engine
    if (!this.engine) return
    this.engine.setVolume(settings.volume)
    if (this.muted) this.engine.setSilent(true, MUTE_FADE_S)
    if (import.meta.env.DEV && new URLSearchParams(location.search).get('audiodebug') === '1') {
      this.closeMeters = exposeMeters(this.ctx!, this.engine)
    }
    this.wake()
    this.onStart(this.ctx!, this.engine.voices)
  }

  private wake(): void {
    if (!document.hidden && !this.stopped) void this.engine?.resume()
  }

  private setMuted(muted: boolean): void {
    this.muted = muted
    this.engine?.setSilent(muted, MUTE_FADE_S)
  }

  /** Nothing updates a hidden page, so its last sounds would drone on. */
  private hide(): void {
    this.engine?.setSilent(true, HIDE_FADE_S)
    clearTimeout(this.sleep)
    this.sleep = setTimeout(() => {
      this.engine?.stopVoices()
      void this.ctx?.suspend().catch(() => {})
    }, HIDE_FADE_S * 1000)
  }

  private show(): void {
    if (this.stopped) return
    clearTimeout(this.sleep)
    this.wake()
    if (!this.muted) this.engine?.setSilent(false, RETURN_FADE_S)
  }
}
