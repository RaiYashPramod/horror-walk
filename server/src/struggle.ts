// What follows a grab: how many presses it takes to get free, how fast they may count, and when it is over. Pure state,
// no clock: `world.ts` calls it once a tick. A client only ever says that a button went down; every number is kept here.
import { f } from './num.ts'

/** Ticks a held player has. */
export const STRUGGLE_TICKS = 120
/** Presses it takes to get free, by which grab of the round it is. After these there is no struggle. */
export const STRUGGLE_PRESSES = [14, 22] as const
/** At most so many presses count in any second (30 ticks). */
export const STRUGGLE_RATE = 12
const STRUGGLE_RATE_TICKS = 30
/** Ticks after getting free in which nobody can be grabbed again, and the stamina they have at the least. */
export const STRUGGLE_IMMUNE_TICKS = 60
export const STRUGGLE_STAMINA = f(0.5)

export interface Struggle {
  /** Presses counted, and how many it takes. */
  presses: number
  need: number
  /** Ticks left. */
  left: number
  /** The ticks at which the presses of the last second were counted, oldest first: never more than `STRUGGLE_RATE`. */
  recent: number[]
}

/** The struggle that the `grab`th grab of a round begins, counted from 1; null for one that nobody gets out of. */
export function struggle_new(grab: number): Struggle | null {
  const need = STRUGGLE_PRESSES[grab - 1]
  return need === undefined ? null : { presses: 0, need, left: STRUGGLE_TICKS, recent: [] }
}

/** The button went down in tick `now`. Dropped if as many as may count in a second already have. */
export function struggle_press(s: Struggle, now: number): void {
  while (s.recent.length > 0 && now - s.recent[0]! >= STRUGGLE_RATE_TICKS) s.recent.shift()
  if (s.recent.length >= STRUGGLE_RATE) return
  s.recent.push(now)
  s.presses += 1
}

/** One tick, after its presses. */
export function struggle_step(s: Struggle): 'held' | 'free' | 'lost' {
  if (s.presses >= s.need) return 'free'
  s.left -= 1
  return s.left <= 0 ? 'lost' : 'held'
}

/** 0..255: how far it has got. */
export function struggle_progress(s: Struggle): number {
  return Math.min(Math.trunc((s.presses * 255) / s.need), 255)
}
