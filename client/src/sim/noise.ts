// How far what a player does carries: the server's rule (`server/src/senses.ts`), worked out from the predicted player.
// A test holds the two together. What hears it, and whether it did, is not known here and not said.
import type { PlayerState } from './types'

/** Metres. */
export const CROUCH_NOISE = 2
export const WALK_NOISE = 6
export const SPRINT_NOISE = 14
export const BREAKER_NOISE = 30
/** Only what carries further than this wakes the entity. */
export const WAKE_RADIUS = 6

/** Metres that this step of `p` carries; walls halve it. `moved` is whether it got them anywhere: standing still is silent. */
export function noiseRadius(p: Pick<PlayerState, 'crouched' | 'sprinting'>, moved: boolean): number {
  if (!moved) return 0
  return p.crouched ? CROUCH_NOISE : p.sprinting ? SPRINT_NOISE : WALK_NOISE
}

/** A sound goes on being shown for this long, so that a tapped key does not flicker. */
const LINGER_MS = 350
/** Longer for one that is over at once. */
const BANG_MS = 1000
/** At most ten changes a second. */
const CHANGE_MS = 100

/** What the noise meter shows: the loudest of the last moments. */
export class NoiseLevel {
  /** Metres. */
  shown = 0
  private changedAt = -Infinity
  /** Until when each loudness counts, the loudest first. */
  private readonly heard: { metres: number; until: number }[] = []

  add(metres: number, now: number, lasting = LINGER_MS): void {
    const { heard } = this
    if (metres <= 0) return
    const until = now + lasting
    const same = heard.find((h) => h.metres === metres)
    if (same) same.until = Math.max(same.until, until)
    else {
      heard.push({ metres, until })
      heard.sort((a, b) => b.metres - a.metres)
    }
  }

  /** Something loud that is over at once. */
  bang(metres: number, now: number): void {
    this.add(metres, now, BANG_MS)
  }

  update(now: number): number {
    const { heard } = this
    for (let i = heard.length - 1; i >= 0; i--) if (now >= heard[i]!.until) heard.splice(i, 1)
    const metres = heard[0]?.metres ?? 0
    if (metres !== this.shown && now - this.changedAt >= CHANGE_MS) {
      this.shown = metres
      this.changedAt = now
    }
    return this.shown
  }

  reset(): void {
    this.heard.length = 0
    this.shown = 0
  }
}
