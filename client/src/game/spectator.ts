/** Whom to watch once out of the round, and what to look at when there is nobody. */
import { PF_ALIVE, type PlayerSnap } from '../net/codec'
import { ROOM_LOBBY, type MallMap } from '../sim/map'
import { FACINGS, type Opening } from '../sim/openings'
import type { Vec2 } from '../sim/types'
import type { CameraPose } from './cutscene'

/**
 * The next player still in the maze after `current` in id order, wrapping around; null if there is none. Someone
 * out of the round is never alive in it, so this never picks the spectator. To stay with `current` for as long as
 * they are in, use `keepSpectateTarget`.
 */
export function pickSpectateTarget(players: readonly PlayerSnap[], current: number | null, dir: 1 | -1): number | null {
  let next: number | null = null
  let wrapped: number | null = null
  for (let i = 0; i < players.length; i++) {
    const { id, flags } = players[i]!
    if (!(flags & PF_ALIVE)) continue
    if (wrapped === null || (id - wrapped) * dir < 0) wrapped = id
    if (current !== null && (id - current) * dir > 0 && (next === null || (id - next) * dir < 0)) next = id
  }
  return next ?? wrapped
}

/** Whether `pickSpectateTarget` has more than one to choose from. */
export function canTurn(players: readonly PlayerSnap[]): boolean {
  let inside = 0
  for (let i = 0; i < players.length; i++) if (players[i]!.flags & PF_ALIVE) inside++
  return inside > 1
}

export function keepSpectateTarget(players: readonly PlayerSnap[], current: number | null): number | null {
  for (let i = 0; i < players.length; i++) {
    if (players[i]!.id === current && players[i]!.flags & PF_ALIVE) return current
  }
  return pickSpectateTarget(players, current, 1)
}

/** Fits in the lobby, which is 6 m across. */
const ORBIT_RADIUS = 2.3
const ORBIT_HEIGHT = 2.9
const ORBIT_RAD_PER_MS = 0.00006

/** A slow circle under the ceiling, looking in and a little down. */
export function orbit(centre: Vec2, timeMs: number, out: CameraPose): void {
  const a = (timeMs * ORBIT_RAD_PER_MS) % (2 * Math.PI)
  out.x = centre.x - Math.sin(a) * ORBIT_RADIUS
  out.z = centre.z - Math.cos(a) * ORBIT_RADIUS
  out.height = ORBIT_HEIGHT
  out.yaw = a
  out.pitch = -0.16
}

/** The middle of the lobby, which every maze has. */
export function lobbyCentre(map: MallMap): Vec2 {
  const room = map.rooms.find((r) => r.kind === ROOM_LOBBY)
  if (room) return { x: (room.c + room.w / 2) * map.cell, z: (room.r + room.h / 2) * map.cell }
  return map.spawns[0] ?? { x: (map.w * map.cell) / 2, z: (map.h * map.cell) / 2 }
}

const EXIT_VIEW = 4
const EXIT_CLEAR = 0.4

/** Looks at the exit from up to 4 m before it, as far back as the wall behind lets one stand. */
export function exitView(map: MallMap, exit: Opening, height: number): CameraPose {
  const [dx, dz] = FACINGS[exit.facing]!
  const { centre } = exit
  const at = (d: number) => ({ x: centre.x + dx * d, z: centre.z + dz * d })
  let d = map.cell
  while (d < EXIT_VIEW && !map.circleBlocked(at(d + 0.1), EXIT_CLEAR, { gate: false, exit: true })) d += 0.1
  return { ...at(d), height, yaw: Math.atan2(-dx, -dz), pitch: 0.1 }
}
