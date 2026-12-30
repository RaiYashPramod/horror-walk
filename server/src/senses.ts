// What the entity can hear and see. Pure: the caller says what happened this tick.
import { cell_of, dist, is_cover, line_clear, type Doors, type MallMap, type Vec2 } from './map.ts'
import type { PlayerState } from './move.ts'
import { F32_PI, F32_TAU, f } from './num.ts'

/** How far (metres) each thing a player does carries. */
export const SENSES_CROUCH_NOISE = 2
export const SENSES_WALK_NOISE = 6
export const SENSES_SPRINT_NOISE = 14
/** Sight range in metres, without and with the target's flashlight on. */
export const SENSES_RANGE = 18
export const SENSES_LIT_RANGE = 36
/** Half the field of view: 35 degrees. */
export const SENSES_HALF_FOV = f(f(35 * F32_PI) / 180)
/** Within this many metres a target is seen whatever the facing or cover. */
export const SENSES_NEAR = 1.5

export interface Noise {
  readonly pos: Vec2
  readonly radius: number
}

/** What `p` was heard doing: moving, by stance. Null for silence. */
export function noise_of(p: PlayerState, moved: boolean): Noise | null {
  if (!moved) return null
  const radius = p.crouched ? SENSES_CROUCH_NOISE : p.sprinting ? SENSES_SPRINT_NOISE : SENSES_WALK_NOISE
  return { pos: p.pos, radius }
}

/** Walls between `ear` and the noise halve how far it carries. */
export function hears(map: MallMap, ear: Vec2, n: Noise, doors: Doors): boolean {
  const reach = line_clear(map, ear, n.pos, doors) ? n.radius : f(n.radius / 2)
  return dist(ear, n.pos) <= reach
}

/**
 * Whether an entity at `eye`, facing `facing` (yaw units), sees `target`: nothing in the way, then either very near, or
 * in range and in the field of view and not crouched in cover.
 */
export function sees(map: MallMap, eye: Vec2, facing: number, target: PlayerState, doors: Doors): boolean {
  if (!line_clear(map, eye, target.pos, doors)) return false
  const d = dist(eye, target.pos)
  if (d <= SENSES_NEAR) return true
  if (target.crouched && is_cover(map, cell_of(map, target.pos))) return false
  const range = target.flashlight ? SENSES_LIT_RANGE : SENSES_RANGE
  if (d > range) return false
  // Yaw 0 faces +z and turns toward +x.
  const a = f(facing * f(F32_TAU / 65536))
  const ahead = f(
    f(f(target.pos.x - eye.x) * f(Math.sin(a))) + f(f(target.pos.z - eye.z) * f(Math.cos(a))),
  )
  return ahead >= f(d * f(Math.cos(SENSES_HALF_FOV)))
}
