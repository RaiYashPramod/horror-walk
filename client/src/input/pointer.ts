/** Longer than any browser that means to answer takes to lock the pointer. */
const ANSWER_MS = 400
/** The rejected promise names the reason and the event does not, but either may come first. */
const REASON_MS = 50
/** Nobody leaves with Esc this soon after coming in: the browser itself has taken the pointer away again. */
const BRIEF_MS = 400
/** Chromium refuses the pointer for 1.25 s after the player has left with Esc. */
const COOLDOWN_MS = 1500
/** After so many refusals or brief locks it is no longer asked for. */
const MAX_REFUSALS = 3
const MAX_BRIEF = 2

export interface PointerEvents {
  /** The pointer has come or gone, or it is now known whether it will. */
  changed(): void
  /** The player has let go of the pointer, or has left the window. */
  left(): void
  /** Why there is no pointer, for whoever wants to know. */
  failed(why: string): void
}

/**
 * The pointer lock on `el`, and what becomes of the game in a browser that will not give it, or not for long: `free` then
 * says to go on without. Every request ends in one of three: locked, `free`, or `waiting` for one more click.
 */
export class PointerHold {
  /** To be played without the lock. Ends if the lock comes after all. */
  free = false
  /** Refused only for now. The next click or key may have it. */
  waiting = false
  lastError: string | null = null
  private hopeless = false
  private refusals = 0
  private brief = 0
  /** When the request that is still open was made. */
  private askedAt: number | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Since when the pointer is locked, and whether that was asked for here. */
  private lockedAt: number | null = null
  private wanted = false
  private lostAt = -Infinity
  /** Whether the game gives the pointer back of its own accord. */
  private releasing = false
  private disposed = false

  constructor(private readonly el: HTMLElement, private readonly on: PointerEvents, signal: AbortSignal) {
    document.addEventListener('pointerlockchange', () => this.change(), { signal })
    document.addEventListener('pointerlockerror', () => {
      const { askedAt } = this
      if (askedAt !== null) setTimeout(() => this.refused('pointerlockerror', askedAt), REASON_MS)
    }, { signal })
  }

  get locked(): boolean {
    return document.pointerLockElement === this.el
  }

  get supported(): boolean {
    return typeof (this.el.requestPointerLock as unknown) === 'function'
  }

  get asking(): boolean {
    return this.askedAt !== null
  }

  /** Call from a click or key press. */
  request(): void {
    if (this.locked || this.asking || this.hopeless) return
    this.waiting = false
    const at = (this.askedAt = performance.now())
    if (!this.supported) return this.refused('Missing', at, true)
    // Esc closes the menu too, but to browsers it is no gesture that earns the pointer.
    const earned = !(window.event instanceof KeyboardEvent && window.event.code === 'Escape')
    this.timer = setTimeout(() => (this.locked ? this.change() : this.refused('NoAnswer', at, false, earned)), ANSWER_MS)
    const failed = (e: unknown) => this.refused(e instanceof Error || e instanceof DOMException ? e.name : String(e), at, false, earned)
    try {
      // Older browsers return nothing.
      const answer = this.el.requestPointerLock() as Promise<void> | undefined
      answer?.catch(failed)
    } catch (e) {
      failed(e)
    }
  }

  /** Gives the pointer back; `left` is not called for that. */
  release(): void {
    if (!this.locked) return
    this.releasing = true
    document.exitPointerLock?.()
  }

  dispose(): void {
    this.disposed = true
    this.close()
    this.release()
  }

  private close(): void {
    clearTimeout(this.timer)
    this.askedAt = null
  }

  private change(): void {
    const now = performance.now()
    if (this.locked) {
      this.wanted = this.asking
      this.close()
      this.lockedAt = now
      this.free = this.waiting = false
      return this.on.changed()
    }
    const { lockedAt, releasing } = this
    this.releasing = false
    if (lockedAt === null) {
      // It says that something has changed, but there was no lock and is none.
      if (this.askedAt !== null) this.refused('ChangeWithoutLock', this.askedAt)
      return
    }
    this.lockedAt = null
    const held = now - lockedAt
    if (releasing) return this.on.changed()
    this.lostAt = now
    if (!this.wanted || held >= BRIEF_MS) {
      this.brief = this.refusals = 0
      this.on.left()
      return this.on.changed()
    }
    this.goFree(`ReleasedAfter${Math.round(held)}ms`, ++this.brief >= MAX_BRIEF)
  }

  private refused(why: string, askedAt: number, forGood = false, earned = true): void {
    // Told twice, or too late to matter.
    if (this.disposed || this.askedAt !== askedAt) return
    this.close()
    if (!forGood && !this.free && (!earned || askedAt - this.lostAt < COOLDOWN_MS)) {
      this.waiting = true
      this.lastError = why
      this.on.failed(`${why}, for now`)
      return this.on.changed()
    }
    this.goFree(why, forGood || ++this.refusals >= MAX_REFUSALS)
  }

  private goFree(why: string, forGood: boolean): void {
    this.free = true
    this.hopeless ||= forGood
    this.lastError = why
    this.on.failed(why)
    this.on.changed()
  }
}
