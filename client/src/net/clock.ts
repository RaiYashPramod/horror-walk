/** Estimates the server's tick from ping round trips. All client times are one monotonic clock. */

export const TICK_MS = 1000 / 30

const WINDOW = 8
const SYNCED_AFTER = 3
/** Errors from here up are jumped over; smaller ones are absorbed gradually. */
const JUMP_MS = 100
/** Fraction of real time by which the estimate may run fast or slow while absorbing an error. */
const SLEW = 0.05

interface Sample {
  nonce: number
  rttMs: number
  /** Server ms minus client ms, taking both legs as equal. */
  offsetMs: number
  /** Server ms at which tick 0 would have run: exact to within one tick, never too early. */
  tickZeroMs: number
}

export class ClockSync {
  private samples: Sample[] = []
  /** Added to client ms to get ms since tick 0: the latest estimate, and the value in use. */
  private target = 0
  private shift: number | null = null
  private lastNow = 0
  private rtt = 0
  private jitter = 0

  /** Median round trip of the recent samples. */
  get rttMs(): number {
    return this.rtt
  }

  /** Mean absolute deviation of the recent round trips. */
  get jitterMs(): number {
    return this.jitter
  }

  get synced(): boolean {
    return this.samples.length >= SYNCED_AFTER
  }

  onPong(nonce: number, clientSendMs: number, serverMs: number, serverTick: number, nowMs: number): void {
    const rttMs = nowMs - clientSendMs
    if (rttMs < 0 || this.samples.some((s) => s.nonce === nonce)) return
    // Bring the slew up to date before its target changes.
    this.serverTickAt(nowMs)

    const tickZeroMs = serverMs - serverTick * TICK_MS
    this.samples.push({ nonce, rttMs, offsetMs: serverMs + rttMs / 2 - nowMs, tickZeroMs })
    if (this.samples.length > WINDOW) this.samples.shift()

    const best = this.samples.reduce((a, b) => (b.rttMs <= a.rttMs ? b : a))
    // The tick is a whole number, so the smallest is the closest. Samples from before the server
    // dropped ticks are too small by at least a tick and no longer count.
    const zeros = this.samples.map((s) => s.tickZeroMs).filter((z) => z > tickZeroMs - 2 * TICK_MS)
    this.target = best.offsetMs - Math.min(...zeros)

    const rtts = this.samples.map((s) => s.rttMs).sort((a, b) => a - b)
    const n = rtts.length
    this.rtt = (rtts[(n - 1) >> 1]! + rtts[n >> 1]!) / 2
    const mean = rtts.reduce((a, b) => a + b) / n
    this.jitter = rtts.reduce((a, b) => a + Math.abs(b - mean), 0) / n
  }

  /**
   * The fractional server tick at client time `nowMs`; 0 before the first pong. Never decreases as
   * `nowMs` advances, except when the estimate was wrong by 100 ms or more.
   */
  serverTickAt(nowMs: number): number {
    if (this.samples.length === 0 && this.shift === null) return 0
    const elapsed = Math.max(nowMs - this.lastNow, 0)
    this.lastNow = Math.max(nowMs, this.lastNow)
    const error = this.shift === null ? Infinity : this.target - this.shift
    if (Math.abs(error) >= JUMP_MS) this.shift = this.target
    else this.shift! += Math.sign(error) * Math.min(Math.abs(error), elapsed * SLEW)
    return (nowMs + this.shift!) / TICK_MS
  }

  /** Forgets the samples, for a new connection. The estimate runs on until the next pong. */
  reset(): void {
    this.samples = []
  }
}
