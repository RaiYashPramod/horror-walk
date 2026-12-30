// The parts that the maze is built and drawn in: 3 × 3 blocks each. What is out of view is skipped a part at a time.
import type { MallMap } from '../sim/map'
import type { Vec2 } from '../sim/types'

/** Cells. A block is 8 of them, and the outermost block of a maze is solid, so the first region starts after it. */
const SIDE = 24
const MARGIN = 8

export interface Region {
  /** Unique within its map. */
  id: number
  /** Cells from (`c0`, `r0`) up to but not including (`c1`, `r1`). */
  c0: number
  r0: number
  c1: number
  r1: number
}

const clamp = (v: number, hi: number) => Math.min(Math.max(v, 0), hi)
const count = (cells: number) => Math.max(Math.ceil((cells - 2 * MARGIN) / SIDE), 1)

export const regionColumns = (map: MallMap): number => count(map.w)

/** The id of the region of a cell. What lies outside of them all, only solid wall, counts to the nearest. */
export function regionOf(map: MallMap, c: number, r: number): number {
  const along = (cell: number, cells: number) => clamp(Math.floor((cell - MARGIN) / SIDE), count(cells) - 1)
  return along(r, map.h) * count(map.w) + along(c, map.w)
}

/** All regions, those nearest to `from` first. Together they cover the map. */
export function regionsOf(map: MallMap, from: Vec2 = { x: 0, z: 0 }): Region[] {
  const [across, down] = [count(map.w), count(map.h)]
  const start = (i: number) => (i === 0 ? 0 : MARGIN + i * SIDE)
  const end = (i: number, n: number, cells: number) => (i === n - 1 ? cells : MARGIN + (i + 1) * SIDE)
  const out: Region[] = []
  for (let j = 0; j < down; j++) {
    for (let i = 0; i < across; i++) {
      out.push({ id: j * across + i, c0: start(i), r0: start(j), c1: end(i, across, map.w), r1: end(j, down, map.h) })
    }
  }
  const away = ({ c0, r0, c1, r1 }: Region) => {
    const gap = (v: number, lo: number, hi: number) => Math.max(lo * map.cell - v, v - hi * map.cell, 0)
    return Math.hypot(gap(from.x, c0, c1), gap(from.z, r0, r1))
  }
  return out.map((region) => ({ region, d: away(region) })).sort((a, b) => a.d - b.d).map(({ region }) => region)
}
