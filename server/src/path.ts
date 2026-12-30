// A* over the map's cells for the entity. Moves are 8-way between cell centres; a diagonal step needs both cells beside
// it open, so a path never cuts a blocked corner.
import { blocked, cell_of, dist, type Cell, type Doors, type MallMap, type Vec2 } from './map.ts'
import { F32_MAX, div, f, f32_clamp } from './num.ts'

/** Safety bound on the cells one search may expand. */
export const PATH_MAX_EXPANSIONS = 12000
/** Step costs, so that all search arithmetic is exact: 14 / 10 stands in for the square root of 2. */
const PATH_STRAIGHT = 10
const PATH_DIAGONAL = 14

const NO_COST = 0xffffffff

/**
 * The frontier. Its entries are ordered by cost so far plus estimate, then by estimate, then by cell, the smallest
 * first. Here the three are the digits of one number, which sorts the same: a cell index is under 2^20 and an estimate
 * under 2^14 (`MAX_SIDE` is 1024), and `PATH_MAX_EXPANSIONS` steps of 14 plus an estimate are under 2^18.
 */
class PathHeap {
  private readonly keys: number[] = []

  push(cost: number, estimate: number, i: number): void {
    const { keys } = this
    const key = (cost * 0x4000 + estimate) * 0x100000 + i
    let k = keys.length
    keys.push(key)
    while (k > 0) {
      const up = (k - 1) >> 1
      if (keys[up]! <= key) break
      keys[k] = keys[up]!
      k = up
    }
    keys[k] = key
  }

  /** The cell of the smallest entry, or -1 when there is none. */
  pop(): number {
    const { keys } = this
    const top = keys[0]
    if (top === undefined) return -1
    const key = keys.pop()!
    const n = keys.length
    if (n > 0) {
      let k = 0
      for (;;) {
        let down = 2 * k + 1
        if (down >= n) break
        if (down + 1 < n && keys[down + 1]! < keys[down]!) down += 1
        if (keys[down]! >= key) break
        keys[k] = keys[down]!
        k = down
      }
      keys[k] = key
    }
    return top % 0x100000
  }
}

export interface PathSearch {
  found: boolean
  /** Cells expanded, the goal included. */
  expansions: number
}

export function path_index(m: MallMap, c: Cell): number {
  return c.r * m.w + c.c
}

export function path_cell_at(m: MallMap, i: number): Cell {
  return { c: i % m.w, r: div(i, m.w) }
}

export function path_centre(m: MallMap, c: Cell): Vec2 {
  return { x: f(f(c.c + 0.5) * m.cell), z: f(f(c.r + 0.5) * m.cell) }
}

/** The cost of the shortest 8-way walk from `a` to `b` on an empty grid. */
export function path_estimate(a: Cell, b: Cell): number {
  const dc = Math.abs(a.c - b.c)
  const dr = Math.abs(a.r - b.r)
  return PATH_STRAIGHT * Math.max(dc, dr) + (PATH_DIAGONAL - PATH_STRAIGHT) * Math.min(dc, dr)
}

/**
 * Fills `out` with the cell centres to walk through, from the first step to the goal's cell (just the goal's when `from`
 * is already in it). False, leaving `out` empty, when either end is not on an open cell, there is no way through, or the
 * search hits `PATH_MAX_EXPANSIONS`.
 */
export function find_path(map: MallMap, from: Vec2, to: Vec2, doors: Doors, out: Vec2[]): boolean {
  return path_search(map, from, to, doors, out).found
}

export function path_search(map: MallMap, from: Vec2, to: Vec2, doors: Doors, out: Vec2[]): PathSearch {
  out.length = 0
  const start = cell_of(map, from)
  const goal = cell_of(map, to)
  if (blocked(map, start, doors) || blocked(map, goal, doors)) return { found: false, expansions: 0 }
  const start_i = path_index(map, start)
  const goal_i = path_index(map, goal)

  // Indexed by cell, and every cell that comes up below is on the grid: `blocked` has said so.
  // A cell's parent is meaningful once its cost is below the maximum.
  const size = map.kinds.length
  const cost = new Uint32Array(size).fill(NO_COST)
  const parent = new Uint32Array(size).fill(start_i)
  const closed = new Uint8Array(size)
  const frontier = new PathHeap()
  cost[start_i] = 0
  const h = path_estimate(start, goal)
  frontier.push(h, h, start_i)

  let expansions = 0
  for (let next = frontier.pop(); next >= 0; next = frontier.pop()) {
    // A cell is pushed again when a cheaper way to it turns up; only the first pop counts.
    if (closed[next]) continue
    if (expansions === PATH_MAX_EXPANSIONS) break
    closed[next] = 1
    expansions += 1
    if (next === goal_i) {
      let i = goal_i
      out.push(path_centre(map, goal))
      while (i !== start_i) {
        i = parent[i]!
        if (i !== start_i) out.push(path_centre(map, path_cell_at(map, i)))
      }
      out.reverse()
      return { found: true, expansions }
    }

    const here = path_cell_at(map, next)
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue
        const there = { c: here.c + dc, r: here.r + dr }
        if (blocked(map, there, doors)) continue
        const diagonal = dr !== 0 && dc !== 0
        if (diagonal
          && (blocked(map, { c: there.c, r: here.r }, doors) || blocked(map, { c: here.c, r: there.r }, doors))) {
          continue
        }
        const i = path_index(map, there)
        const through = cost[next]! + (diagonal ? PATH_DIAGONAL : PATH_STRAIGHT)
        if (closed[i] || through >= cost[i]!) continue
        cost[i] = through
        parent[i] = next
        const h = path_estimate(there, goal)
        frontier.push(through + h, h, i)
      }
    }
  }
  return { found: false, expansions }
}

/**
 * `p` itself when it is on an open cell, else the centre of the open cell closest to it. A non-finite coordinate counts
 * as 0 and one off the grid as its edge. A map with no open cell gives `p` back.
 */
export function nearest_open(map: MallMap, p: Vec2, doors: Doors): Vec2 {
  if (!blocked(map, cell_of(map, p), doors)) return p
  const near = { x: path_onto_grid(p.x, map.w, map.cell), z: path_onto_grid(p.z, map.h, map.cell) }
  let best = p
  let best_dist = F32_MAX
  for (let i = 0; i < map.kinds.length; i++) {
    const c = path_cell_at(map, i)
    if (blocked(map, c, doors)) continue
    const centre = path_centre(map, c)
    const d = dist(near, centre)
    if (d < best_dist) {
      best = centre
      best_dist = d
    }
  }
  return best
}

export function path_onto_grid(v: number, cells: number, cell: number): number {
  if (!Number.isFinite(v)) return 0
  return f32_clamp(v, 0, f(cells * cell))
}
