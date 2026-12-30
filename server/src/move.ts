// Player movement, one input per tick. Pure: the browser client mirrors `move_step` to predict its own player, so every
// operation is f32 and happens in exactly this order. `shared/vectors/move.json` holds the two sides together.
//
// `f(Math.sin(a))` and `f(Math.cos(a))` are what the client computes.
import { BTN_CROUCH, BTN_FLASH, BTN_SPRINT, type Input } from './codec.ts'
import { circle_blocked, type Doors, type MallMap, type Vec2 } from './map.ts'
import { F32_TAU, f, f32_clamp } from './num.ts'

export const DT = f(1 / 30)
export const RADIUS = f(0.3)
export const WALK = f(2.2)
export const CROUCH = f(1.1)
export const SPRINT = f(4.5)
export const STAMINA_DRAIN = f(1 / 6)
export const STAMINA_FILL = f(1 / 10)
export const WINDED_UNTIL = f(0.2)
/** `inp.yaw` units to radians. */
export const YAW_TO_RAD = f(F32_TAU / 65536)
/** Squared stick deflection at or below which the player counts as standing still. */
const STILL = f(0.0001)

/** Take a copy (`{ ...p }`) before changing one that something else holds. */
export interface PlayerState {
  pos: Vec2
  yaw: number
  pitch: number
  stamina: number
  winded: boolean
  crouched: boolean
  sprinting: boolean
  flashlight: boolean
}

export function move_step(p: PlayerState, inp: Input, m: MallMap, doors: Doors): PlayerState {
  const crouched = (inp.buttons & BTN_CROUCH) !== 0
  const a = f(inp.yaw * YAW_TO_RAD)
  let fx = f(inp.mx / 127)
  let fz = f(inp.mz / 127)
  const square = f(f(fx * fx) + f(fz * fz))
  if (square > 1) {
    const length = f(Math.sqrt(square))
    fx = f(fx / length)
    fz = f(fz / length)
  }
  const sin = f(Math.sin(a))
  const cos = f(Math.cos(a))
  const dx = f(f(fx * cos) + f(fz * sin))
  const dz = f(f(fz * cos) - f(fx * sin))

  // Taken from the normalised axes. A deflection too small to count still moves the player.
  const moving = f(f(fx * fx) + f(fz * fz)) > STILL
  const sprinting = (inp.buttons & BTN_SPRINT) !== 0 && !crouched && moving && !p.winded && p.stamina > 0
  const change = sprinting ? f(p.stamina - f(STAMINA_DRAIN * DT)) : f(p.stamina + f(STAMINA_FILL * DT))
  const stamina = f32_clamp(change, 0, 1)
  const winded = (p.winded || stamina === 0) && stamina < WINDED_UNTIL
  const speed = sprinting ? SPRINT : crouched ? CROUCH : WALK

  // One axis at a time, so a blocked axis keeps its value and the other slides along the wall.
  let pos = p.pos
  const next_x = { x: f(pos.x + f(f(dx * speed) * DT)), z: pos.z }
  if (!circle_blocked(m, next_x, RADIUS, doors)) pos = next_x
  const next_z = { x: pos.x, z: f(pos.z + f(f(dz * speed) * DT)) }
  if (!circle_blocked(m, next_z, RADIUS, doors)) pos = next_z

  return {
    pos,
    yaw: inp.yaw,
    pitch: inp.pitch,
    stamina,
    winded,
    crouched,
    sprinting,
    flashlight: (inp.buttons & BTN_FLASH) !== 0,
  }
}
