// When ticks are due, and what they cost.

export const TICK_NS = 33_333_333n
const MAX_CATCH_UP = 5n
const STATS_TICKS = 1800

/** Fixed-rate schedule over a monotonic nanosecond clock. */
export class Ticker {
  readonly period_ns: bigint
  next_ns: bigint

  constructor(now_ns: bigint, period_ns: bigint) {
    this.period_ns = period_ns
    this.next_ns = now_ns + period_ns
  }

  /**
   * Steps owed at `now_ns`, at most 5. The schedule is absolute, so late wake-ups do not accumulate; after a longer
   * stall the backlog is dropped and the schedule restarts at `now_ns`.
   */
  due(now_ns: bigint): number {
    if (now_ns < this.next_ns) return 0
    const owed = (now_ns - this.next_ns) / this.period_ns + 1n
    if (owed > MAX_CATCH_UP) {
      this.next_ns = now_ns + this.period_ns
      return Number(MAX_CATCH_UP)
    }
    this.next_ns += owed * this.period_ns
    return Number(owed)
  }
}

/** How long ticks took since the last report, for `MALL_STATS`. */
export class TickStats {
  private ticks = 0
  private spent_ns = 0n
  private worst_ns = 0n

  /** Counts a tick. After every minute's worth of them there is a line to print, and it starts anew. */
  note(took_ns: bigint): string | null {
    this.ticks += 1
    this.spent_ns += took_ns
    if (took_ns > this.worst_ns) this.worst_ns = took_ns
    if (this.ticks < STATS_TICKS) return null
    const mean = this.spent_ns / BigInt(this.ticks) / 1000n
    const line = `stats: ${this.ticks} ticks, mean ${mean} us, worst ${this.worst_ns / 1000n} us`
    this.ticks = 0
    this.spent_ns = 0n
    this.worst_ns = 0n
    return line
  }
}
