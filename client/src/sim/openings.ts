// The doorways that a map's doors stand in, the gates of the lobby and the way out, and the walls its breakers hang on.
import type { MallMap, Room } from './map'
import type { Vec2 } from './types'

/** Columns, rows. */
export type Step = readonly [number, number]

/** What lies ahead of something turned by 0, 1, 2 and 3 quarters. */
export const FACINGS: readonly Step[] = [[0, 1], [1, 0], [0, -1], [-1, 0]]

/** A straight row of door cells: `length` of them from (`c`, `r`) on along `along`. */
export interface Opening {
  c: number
  r: number
  length: number
  along: Step
  /** Which of `FACINGS` is the side of it that people come from: the lobby, or for the exit the maze. */
  facing: number
  /** In metres. */
  centre: Vec2
}

const OPEN = { gate: true, exit: true }

export function openings(map: MallMap, kind: 'G' | 'E'): Opening[] {
  const out: Opening[] = []
  const taken = new Set<number>()
  const wanted = (c: number, r: number) => map.kindAt(c, r) === kind && !taken.has(r * map.w + c)
  for (let r = 0; r < map.h; r++) {
    for (let c = 0; c < map.w; c++) {
      if (!wanted(c, r)) continue
      const along: Step = !wanted(c + 1, r) && wanted(c, r + 1) ? [0, 1] : [1, 0]
      let length = 0
      while (wanted(c + along[0] * length, r + along[1] * length)) {
        taken.add((r + along[1] * length) * map.w + c + along[0] * length)
        length++
      }
      const centre = {
        x: (c + 0.5 + (along[0] * (length - 1)) / 2) * map.cell,
        z: (r + 0.5 + (along[1] * (length - 1)) / 2) * map.cell,
      }
      out.push({ c, r, length, along, centre, facing: facingOf(map, c, r, along, centre) })
    }
  }
  return out
}

/** Whichever side can be walked on; if both can, the one toward where players start. */
function facingOf(map: MallMap, c: number, r: number, along: Step, centre: Vec2): number {
  const [ahead, behind] = along[1] ? [1, 3] : [0, 2]
  const free = (facing: number) => !map.blocked(c + FACINGS[facing]![0], r + FACINGS[facing]![1], OPEN)
  if (free(ahead) !== free(behind)) return free(ahead) ? ahead : behind
  const start = map.spawns[0] ?? centre
  const toward = (start.x - centre.x) * FACINGS[ahead]![0] + (start.z - centre.z) * FACINGS[ahead]![1]
  return toward >= 0 ? ahead : behind
}

export function nearest(list: readonly Opening[], to: Vec2): Opening | null {
  let best: Opening | null = null
  let least = Infinity
  for (let i = 0; i < list.length; i++) {
    const { centre } = list[i]!
    const d = Math.hypot(centre.x - to.x, centre.z - to.z)
    if (d >= least) continue
    least = d
    best = list[i]!
  }
  return best
}

/** The ways into a room: the rows of cells that can be walked on just outside its floor. */
export function doorways(map: MallMap, room: Room): { c: number; r: number }[][] {
  const out: { c: number; r: number }[][] = []
  const sides: [number, number, Step, number][] = [
    [room.c, room.r - 1, [1, 0], room.w], [room.c, room.r + room.h, [1, 0], room.w],
    [room.c - 1, room.r, [0, 1], room.h], [room.c + room.w, room.r, [0, 1], room.h],
  ]
  for (const [c, r, [dc, dr], length] of sides) {
    let row: { c: number; r: number }[] = []
    for (let i = 0; i < length; i++) {
      const at = { c: c + dc * i, r: r + dr * i }
      if (map.blocked(at.c, at.r, OPEN)) row = []
      else if (row.push(at) === 1) out.push(row)
    }
  }
  return out
}

/** The wall cell that a breaker hangs on, and which of `FACINGS` it looks to: the cell to throw it from. */
export interface Mount {
  c: number
  r: number
  facing: number
}

/** By breaker id. Of several walls, it is on the one that looks into the room; null without any. */
export function breakerMounts(map: MallMap): (Mount | null)[] {
  return map.breakers.map((at) => {
    const { c, r } = map.cellOf(at)
    const room = map.roomAt(at)
    const inward = room ? [room.c + (room.w - 1) / 2 - c, room.r + (room.h - 1) / 2 - r] as const : [0, 0] as const
    let best: Mount | null = null
    let most = -Infinity
    FACINGS.forEach(([dc, dr], facing) => {
      const depth = dc * inward[0] + dr * inward[1]
      if (map.kindAt(c - dc, r - dr) !== '#' || depth <= most) return
      most = depth
      best = { c: c - dc, r: r - dr, facing }
    })
    return best
  })
}
