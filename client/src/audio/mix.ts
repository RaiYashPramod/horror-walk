/** What is heard when, and how loudly: the decisions behind the sound, without any Web Audio. */
import type { Vec2 } from '../sim/types'

export type Pace = 'crouch' | 'walk' | 'sprint'

/** Metres within which the entity is felt in the lights, and in one's own chest. */
const BUZZ_REACH = 25
const HEART_REACH = 15
/** Steps are heard to about 20 m; the rest of the way they fade to nothing, so none is ever cut off. */
export const ENTITY_REACH = 26
export const PLAYER_REACH = 20

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)

const STEP_MS = { crouch: 620, walk: 480, sprint: 290 }

export function footstepIntervalMs(speed: Pace): number {
  return STEP_MS[speed]
}

/** Peak level of one's own steps, which go with the noise meter: next to nothing crouched, soft walking, loud running. */
export const STEP_LEVEL = { crouch: 0.02, walk: 0.106, sprint: 0.45 }
/** Of somebody else's, right beside one: they tell where the others are. From 3 m on they are no louder than one's own. */
export const OTHER_STEP_LEVEL = { crouch: 0.035, walk: 0.18, sprint: 0.75 }

export const paceOf = (w: { sprinting: boolean; crouched: boolean }): Pace =>
  w.crouched ? 'crouch' : w.sprinting ? 'sprint' : 'walk'

/** Milliseconds between the entity's steps in each of its states; 0 where it does not walk. */
const ENTITY_STEP_MS = [0, 1050, 820, 355, 900, 0, 980, 0, 0]

export function entityStepMs(state: number): number {
  return ENTITY_STEP_MS[state] ?? 0
}

export interface ThreatMix { buzz: number; heartbeat: number; lowpassHz: number }

/** Levels 0..1 for an entity `distM` metres away, and how much of its own sound gets through. Writes to `out` if given. */
export function threatMix(distM: number | null, out: ThreatMix = { buzz: 0, heartbeat: 0, lowpassHz: 0 }): ThreatMix {
  const d = distM ?? Infinity
  out.buzz = clamp01(1 - d / BUZZ_REACH) ** 1.6
  out.heartbeat = clamp01(1 - d / HEART_REACH) ** 0.8
  out.lowpassHz = 150 + 6000 * Math.exp(-d / 4.5)
  return out
}

export function heartBpm(distM: number): number {
  return 70 + 70 * clamp01(1 - distM / HEART_REACH)
}

/** Loudness 1..0 at `distM`, reaching silence at `reach`. */
export function heard(distM: number, reach: number): number {
  return clamp01(1 - distM / reach) / (1 + distM / 6)
}

/** Treble left in an ordinary sound after `distM` metres of mall. */
export function airLowpassHz(distM: number): number {
  return 400 + 11000 * Math.exp(-distM / 7)
}

const MOVING_ABOVE = 0.6
const STILL_BELOW = 0.35
const SMOOTH_MS = 70
/** Positions stall for a frame or two whenever a snapshot is late. */
const STALL_MS = 160
/** Faster than anything runs: it was put somewhere else. */
const TELEPORT = 12

/** Tells from positions alone whether something is walking. */
export class Motion {
  moving = false
  private x = NaN
  private z = NaN
  private speed = 0
  private stillFor = 0

  update(at: Vec2, dtMs: number): boolean {
    if (dtMs <= 0) return this.moving
    const v = (Math.hypot(at.x - this.x, at.z - this.z) / dtMs) * 1000
    this.x = at.x
    this.z = at.z
    // NaN, the first time, fails this too.
    if (!(v <= TELEPORT)) {
      this.speed = this.stillFor = 0
      return (this.moving = false)
    }
    this.speed += (v - this.speed) * (1 - Math.exp(-dtMs / SMOOTH_MS))
    this.stillFor = this.speed < STILL_BELOW ? this.stillFor + dtMs : 0
    if (this.speed > MOVING_ABOVE) this.moving = true
    else if (this.stillFor > STALL_MS) this.moving = false
    return this.moving
  }

  /** Forgets where it was. */
  lose(): void {
    this.x = NaN
    this.moving = false
  }
}

/** How far into the first stride a foot already is when it sets off. */
const FIRST_STEP = 0.3

/** Says when the next step, or heartbeat, is due. */
export class Rhythm {
  private wait = 0
  private going = false

  /** True on the frame a beat falls. `intervalMs` 0 is standing still. */
  due(dtMs: number, intervalMs: number): boolean {
    if (!intervalMs) return (this.going = false)
    if (!this.going) {
      this.going = true
      this.wait = intervalMs * FIRST_STEP
    }
    // Breaking into a run shortens the stride already begun.
    this.wait = Math.min(this.wait, intervalMs) - dtMs
    if (this.wait > 0) return false
    // At most one per frame: what was missed stays missed.
    this.wait = Math.max(this.wait + intervalMs, 0)
    return true
  }
}
