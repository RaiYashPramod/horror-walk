// Mirror of the server's move_step: same operation order, every result rounded to f32.
import type { MallMap } from './map'
import {
  BTN_CROUCH, BTN_FLASH, BTN_SPRINT, CROUCH, DT, RADIUS, SPRINT, STAMINA_DRAIN, STAMINA_FILL, WALK, WINDED_UNTIL,
  type Doors, type Input, type PlayerState,
} from './types'

const f = Math.fround

/** Radians per yaw unit: 2π / 65536. */
const YAW_STEP = f(f(2 * f(Math.PI)) / 65536)

/** Advances one player by one tick of `DT`. Pure: returns a new state. */
export function moveStep(p: PlayerState, inp: Input, map: MallMap, doors: Doors): PlayerState {
  const crouched = (inp.buttons & BTN_CROUCH) !== 0

  const a = f(inp.yaw * YAW_STEP)
  let fx = f(inp.mx / 127)
  let fz = f(inp.mz / 127)
  let lenSq = f(f(fx * fx) + f(fz * fz))
  if (lenSq > 1) {
    const len = f(Math.sqrt(lenSq))
    fx = f(fx / len)
    fz = f(fz / len)
    lenSq = f(f(fx * fx) + f(fz * fz))
  }
  const sin = f(Math.sin(a))
  const cos = f(Math.cos(a))
  const dx = f(f(fx * cos) + f(fz * sin))
  const dz = f(f(fz * cos) - f(fx * sin))

  const moving = lenSq > f(0.0001)
  const sprinting = (inp.buttons & BTN_SPRINT) !== 0 && !crouched && moving && !p.winded && p.stamina > 0

  const change = sprinting ? f(-f(STAMINA_DRAIN * DT)) : f(STAMINA_FILL * DT)
  const stamina = Math.min(Math.max(f(p.stamina + change), 0), 1)
  let winded = p.winded
  if (stamina === 0) winded = true
  if (stamina >= WINDED_UNTIL) winded = false

  const speed = sprinting ? SPRINT : crouched ? CROUCH : WALK

  // One axis at a time, so a blocked axis keeps its value and the other slides.
  let { x, z } = p.pos
  const nx = f(x + f(f(dx * speed) * DT))
  if (!map.circleBlocked({ x: nx, z }, RADIUS, doors)) x = nx
  const nz = f(z + f(f(dz * speed) * DT))
  if (!map.circleBlocked({ x, z: nz }, RADIUS, doors)) z = nz

  return {
    pos: { x, z },
    yaw: inp.yaw,
    pitch: inp.pitch,
    stamina,
    winded,
    crouched,
    sprinting,
    flashlight: (inp.buttons & BTN_FLASH) !== 0,
  }
}
