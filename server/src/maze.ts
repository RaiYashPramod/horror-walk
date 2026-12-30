// A new maze for every round, as a `MallMap` like any other: corridors, a lobby in the middle, rooms with breakers and
// one exit in the outer wall. It is planned on a coarse grid of blocks of 8 x 8 cells (4 m), of which the outermost ring
// is solid wall. A corridor fills the middle 4 x 4 cells of its block, which leaves walls 4 cells thick between corridors
// that run side by side; a room takes 2 x 2 blocks. Only then is the plan drawn in cells, and `maze_fault` checks the
// result from its cells alone.
//
// Deterministic: the only randomness is a generator seeded by the caller, and the same seed gives the same maze as the
// original server. That holds only while every draw from `rng` happens in the same order.
import {
  BREAKER, COVER, ENTITY, EXIT, FLOOR, GATE, ITEM, LIGHT, PLAYER, ROOM_BREAKER, ROOM_LOBBY, ROOM_PLAIN, WALL,
  map_from_cells, type Cell, type MallMap, type Room,
} from './map.ts'
import {
  MAZE_BREAKER_GAP, MAZE_DOORS_OPEN, MAZE_EXIT_PERCENT, MAZE_MIN_ITEMS, MAZE_MIN_SPAWNS, MAZE_SPAWN_STEPS,
  maze_cells_from, maze_in_sight, maze_room_cells, maze_valid,
} from './maze_check.ts'
import { at, div, f32_show, put, trap, type Ref } from './num.ts'
import { path_centre, path_index } from './path.ts'

/** Cells along the side of a block, and of a corridor's floor in the middle of it. */
export const MAZE_BLOCK = 8
export const MAZE_WIDE = 4
/** Wall cells between the edge of a block and its floor. */
export const MAZE_WALL = 2
/** Cells along the side of a room's floor. */
export const MAZE_ROOM = 12
export const MAZE_CELL = 0.5

/**
 * Seeds tried from the one asked for, and plans drawn from each. At 9 blocks, where the parts only just fit, some 25
 * plans are drawn for a valid maze; at 13 mostly one.
 */
const MAZE_SEEDS = 64
const MAZE_DRAWS = 512
/** Tries at finding a place for one room, and at making one more dead end. */
const MAZE_ROOM_TRIES = 40
const MAZE_SWAP_TRIES = 400
/** Dead ends wanted before a quarter of them are opened up. */
const MAZE_ENDS = 11
/** The most ghost spawns placed. */
const MAZE_MAX_SPAWNS = 8
/** The most places to wander to that a maze may have; the tests find 23 at most. */
export const MAZE_MAX_WANDER = 40

/** `MazePlan.room_at` of a block that is not part of a room. */
export const MAZE_CORRIDOR = -1
export const MAZE_SOLID = -2

/** The four directions, east, south, west, north; the opposite of `d` is `(d + 2) % 4`. */
export const MAZE_DC: readonly number[] = [1, 0, -1, 0]
export const MAZE_DR: readonly number[] = [0, 1, 0, -1]

/**
 * A maze in blocks, which are numbered row by row. A block's links are bits, one per direction, set on both sides of an
 * opening. The four blocks of a room are linked to each other.
 */
export interface MazePlan {
  /** Blocks along a side. */
  n: number
  /** For each block, the index of its room, `MAZE_CORRIDOR` or `MAZE_SOLID`. */
  room_at: Int32Array
  links: Uint8Array
  rooms: MazeRoom[]
  /** The block with the exit, and the side of it the exit is on. */
  exit: number
  exit_side: number
  /** Where to stand at the breaker of each `ROOM_BREAKER`, in the order of `rooms`. */
  breakers: Cell[]
}

/** A room's kind and its top left block. */
export interface MazeRoom {
  readonly kind: number
  readonly at: number
}

/** The state of `maze_rand`, a u64. */
export type Rng = Ref<bigint>

const u64 = (v: bigint): bigint => BigInt.asUintN(64, v)

/** splitmix64. */
export function maze_rand(rng: Rng): bigint {
  rng.v = u64(rng.v + 0x9e3779b97f4a7c15n)
  let z = rng.v
  z = u64((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n)
  z = u64((z ^ (z >> 27n)) * 0x94d049bb133111ebn)
  return z ^ (z >> 31n)
}

/** Any of 0..n, which must not be empty. */
export function maze_pick(rng: Rng, n: number): number {
  if (n === 0) trap('division by zero')
  return Number(maze_rand(rng) % BigInt(n))
}

export function maze_shuffle(xs: number[], rng: Rng): void {
  for (let i = 1; i < xs.length; i++) {
    const k = maze_pick(rng, i + 1)
    const x = at(xs, i)
    put(xs, i, at(xs, k))
    put(xs, k, x)
  }
}

/**
 * A valid maze of `blocks` x `blocks` blocks, `blocks` being 9, 11 or 13. The same arguments give the same maze. When
 * nothing valid comes of `seed`, a u64, the seeds after it are tried in turn, and the map's own `seed` is the one that did.
 */
export function generate_maze(seed: bigint, blocks: number): MallMap {
  if (blocks !== 9 && blocks !== 11 && blocks !== 13) trap(`no maze is ${blocks} blocks wide`)
  if (seed !== u64(seed)) trap(`${seed} is not a u64`)
  let tried = seed
  for (let i = 0; i < MAZE_SEEDS; i++) {
    const m = maze_from_seed(tried, blocks, { v: 0 })
    if (m !== null) return m
    tried = u64(tried + 1n)
  }
  // Out of reach: one plan in 25 or better is valid, and thousands have been drawn by now. In the tests no seed has had
  // to fall back on the next.
  trap(`no maze of ${blocks} blocks from seed ${seed}`)
}

/** The first valid maze among the plans drawn from `seed`; `draws` counts them. */
export function maze_from_seed(seed: bigint, blocks: number, draws: Ref<number>): MallMap | null {
  const rng: Rng = { v: seed }
  for (let i = 0; i < MAZE_DRAWS; i++) {
    draws.v += 1
    const p = maze_plan(blocks, rng)
    if (p === null) continue
    const m = maze_draw(p, seed, rng)
    if (m === null) continue
    if (maze_valid(m)) return m
  }
  return null
}

// The plan.

/** One try at a plan; null when the pieces do not fit. */
function maze_plan(n: number, rng: Rng): MazePlan | null {
  const p: MazePlan = {
    n,
    room_at: new Int32Array(n * n).fill(MAZE_CORRIDOR),
    links: new Uint8Array(n * n),
    rooms: [],
    exit: 0,
    exit_side: 0,
    breakers: [],
  }
  for (let i = 0; i < n; i++) {
    for (const b of [i, (n - 1) * n + i, i * n, i * n + n - 1]) put(p.room_at, b, MAZE_SOLID)
  }
  if (!maze_place_rooms(p, rng)) return null
  if (!maze_carve(p, rng)) return null
  maze_branch(p, rng)
  if (!maze_open_rooms(p, rng)) return null
  // Loops towards the farthest place for the exit, else towards the next.
  const tree = p.links.slice()
  for (const goal of maze_edge_by_distance(p, rng)) {
    if (maze_open_ends(p, goal, rng) && maze_place_exit(p, rng)) return p
    p.links = tree.slice()
  }
  return null
}

/** The block next to `b` in direction `d`. `b` is not in the outermost ring. */
export function maze_step(n: number, b: number, d: number): number {
  const to = d === 0 ? b + 1 : d === 1 ? b + n : d === 2 ? b - 1 : b - n
  if (to < 0) trap('integer overflow')
  return to
}

export function maze_linked(p: MazePlan, b: number, d: number): boolean {
  return (at(p.links, b) & (1 << d)) !== 0
}

/** Opens the wall on side `d` of `b`, or closes it again. */
function maze_toggle(p: MazePlan, b: number, d: number): void {
  const other = maze_step(p.n, b, d)
  put(p.links, b, at(p.links, b) ^ (1 << d))
  put(p.links, other, at(p.links, other) ^ (1 << ((d + 2) % 4)))
}

/** How many ways lead out of `b`. */
export function maze_ways(p: MazePlan, b: number): number {
  let ways = 0
  for (let d = 0; d < 4; d++) if (maze_linked(p, b, d)) ways += 1
  return ways
}

export function maze_is_corridor(p: MazePlan, b: number): boolean {
  return at(p.room_at, b) === MAZE_CORRIDOR
}

/** Whether `a` and `b` are one block or belong to one room. */
function maze_same(p: MazePlan, a: number, b: number): boolean {
  return a === b || (at(p.room_at, a) >= 0 && at(p.room_at, a) === at(p.room_at, b))
}

/** Corridor blocks with one way in. */
export function maze_dead_ends(p: MazePlan): number[] {
  const ends: number[] = []
  for (let b = 0; b < p.links.length; b++) {
    if (maze_is_corridor(p, b) && maze_ways(p, b) === 1) ends.push(b)
  }
  return ends
}

/**
 * The number of blocks walked from `from`, or from the room it is in, to every block; -1 for those out of reach.
 * `without` and the rest of its room are not walked through.
 */
function maze_walk(p: MazePlan, from: number, without: number | null): Int32Array {
  const far = new Int32Array(p.links.length).fill(-1)
  const queue: number[] = []
  for (let b = 0; b < p.links.length; b++) {
    if (maze_same(p, b, from)) {
      put(far, b, 0)
      queue.push(b)
    }
  }
  let next = 0
  while (next < queue.length) {
    const b = at(queue, next)
    next += 1
    for (let d = 0; d < 4; d++) {
      if (!maze_linked(p, b, d)) continue
      const to = maze_step(p.n, b, d)
      if (at(far, to) >= 0) continue
      if (without !== null && maze_same(p, to, without)) continue
      put(far, to, at(far, b) + 1)
      queue.push(to)
    }
  }
  return far
}

/**
 * A block, or a block of a room, that every way from `from` to `to` goes through; null when there are two ways with
 * nothing in common. `to` must be in reach.
 */
export function maze_bottleneck(p: MazePlan, from: number, to: number): number | null {
  // Such a block is on the shortest way too, so only those need trying.
  const far = maze_walk(p, from, null)
  let b = to
  while (at(far, b) > 1) {
    for (let d = 0; d < 4; d++) {
      if (!maze_linked(p, b, d)) continue
      const nearer = maze_step(p.n, b, d)
      if (at(far, nearer) === at(far, b) - 1) {
        b = nearer
        break
      }
    }
    if (!maze_same(p, b, to) && at(maze_walk(p, from, b), to) < 0) return b
  }
  return null
}

/**
 * The lobby in the middle, three breaker rooms well apart, and one or two plain rooms (one in the smallest maze, which
 * has no space for more).
 */
function maze_place_rooms(p: MazePlan, rng: Rng): boolean {
  const middle = div(p.n - 3, 2)
  const row = middle + maze_pick(rng, 2)
  maze_add_room(p, ROOM_LOBBY, row * p.n + middle + maze_pick(rng, 2))
  const plain = p.n > 9 ? 1 + maze_pick(rng, 2) : 1
  for (let i = 0; i < 3 + plain; i++) {
    const kind = i < 3 ? ROOM_BREAKER : ROOM_PLAIN
    let placed = false
    for (let t = 0; t < MAZE_ROOM_TRIES; t++) {
      const r = 1 + maze_pick(rng, p.n - 3)
      const b = r * p.n + 1 + maze_pick(rng, p.n - 3)
      if (maze_room_fits(p, kind, b)) {
        maze_add_room(p, kind, b)
        placed = true
        break
      }
    }
    if (!placed) return false
  }
  return true
}

/** The blocks of a room whose top left one is `b`. */
function maze_room_blocks(n: number, b: number): number[] {
  return [b, b + 1, b + n, b + n + 1]
}

function maze_room_fits(p: MazePlan, kind: number, b: number): boolean {
  for (const block of maze_room_blocks(p.n, b)) if (!maze_is_corridor(p, block)) return false
  if (kind !== ROOM_BREAKER) return true
  for (const other of p.rooms) {
    if (other.kind !== ROOM_BREAKER) continue
    if (Math.abs((b % p.n) - (other.at % p.n)) < 3 && Math.abs(div(b, p.n) - div(other.at, p.n)) < 3) return false
  }
  return true
}

function maze_add_room(p: MazePlan, kind: number, b: number): void {
  const room = p.rooms.length
  for (const block of maze_room_blocks(p.n, b)) put(p.room_at, block, room)
  maze_toggle(p, b, 0)
  maze_toggle(p, b, 1)
  maze_toggle(p, b + p.n + 1, 2)
  maze_toggle(p, b + p.n + 1, 3)
  p.rooms.push({ kind, at: b })
}

/**
 * Links all corridor blocks into a tree by a random depth-first walk; false when the rooms keep it from getting to them
 * all.
 */
function maze_carve(p: MazePlan, rng: Rng): boolean {
  const blocks: number[] = []
  for (let b = 0; b < p.links.length; b++) if (maze_is_corridor(p, b)) blocks.push(b)
  const seen = new Uint8Array(p.links.length)
  const trail = [at(blocks, maze_pick(rng, blocks.length))]
  put(seen, at(trail, 0), 1)
  let reached = 1
  while (trail.length > 0) {
    const b = at(trail, trail.length - 1)
    const ways: number[] = []
    for (let d = 0; d < 4; d++) {
      const to = maze_step(p.n, b, d)
      if (maze_is_corridor(p, to) && !at(seen, to)) ways.push(d)
    }
    if (ways.length === 0) {
      trail.pop()
      continue
    }
    const d = at(ways, maze_pick(rng, ways.length))
    maze_toggle(p, b, d)
    const to = maze_step(p.n, b, d)
    put(seen, to, 1)
    reached += 1
    trail.push(to)
  }
  return reached === blocks.length
}

/**
 * Reshapes the tree until it has `MAZE_ENDS` dead ends, which a depth-first walk alone does not give: a block that is
 * merely passed through is cut off on one side, and the part that comes loose is tied on again between two other blocks.
 * With one of those a dead end their number stays the same, which still helps: another shape may have the place for one
 * more.
 */
function maze_branch(p: MazePlan, rng: Rng): void {
  for (let t = 0; t < MAZE_SWAP_TRIES; t++) {
    if (maze_dead_ends(p).length >= MAZE_ENDS) return
    const x = maze_pick(rng, p.links.length)
    if (!maze_is_corridor(p, x) || maze_ways(p, x) !== 2) continue
    let cut = maze_pick(rng, 4)
    while (!maze_linked(p, x, cut)) cut = (cut + 1) % 4
    maze_toggle(p, x, cut)
    const side = maze_walk(p, x, null)
    // Ties, as block * 4 + direction. A block left with no way in at all may have one.
    const ties: number[] = []
    for (let b = 0; b < p.links.length; b++) {
      if (!maze_is_corridor(p, b) || at(side, b) < 0 || b === x) continue
      for (let d = 0; d < 4; d++) {
        const to = maze_step(p.n, b, d)
        if (!maze_is_corridor(p, to) || at(side, to) >= 0) continue
        if (maze_ways(p, b) !== 1 || maze_ways(p, to) !== 1) ties.push(b * 4 + d)
      }
    }
    if (ties.length === 0) {
      maze_toggle(p, x, cut)
    } else {
      maze_toggle_tie(p, at(ties, maze_pick(rng, ties.length)))
    }
  }
}

/** Toggles the wall that `tie`, block * 4 + direction, stands for. */
function maze_toggle_tie(p: MazePlan, tie: number): void {
  maze_toggle(p, div(tie, 4), tie % 4)
}

/**
 * Gives each room its doorways, onto corridor blocks that are no dead ends: two, though a plain room may have one, and so
 * may a breaker room with no place for a second.
 */
function maze_open_rooms(p: MazePlan, rng: Rng): boolean {
  for (const room of p.rooms) {
    // Doorways, as block * 4 + direction.
    const ways: number[] = []
    for (const b of maze_room_blocks(p.n, room.at)) {
      for (let d = 0; d < 4; d++) {
        const to = maze_step(p.n, b, d)
        if (maze_is_corridor(p, to) && maze_ways(p, to) > 1) ways.push(b * 4 + d)
      }
    }
    maze_shuffle(ways, rng)
    const want = room.kind === ROOM_PLAIN ? 1 + maze_pick(rng, 2) : 2
    const least = room.kind === ROOM_LOBBY ? 2 : 1
    if (ways.length < least) return false
    for (let k = 0; k < Math.min(want, ways.length); k++) maze_toggle_tie(p, at(ways, k))
  }
  return true
}

/**
 * Opens a quarter of the dead ends, rounded up, into the corridor behind one of their walls, so that there are loops;
 * fewer where that would leave less than 8. The first to go are those that give the block `goal` a second way from the
 * lobby.
 */
function maze_open_ends(p: MazePlan, goal: number, rng: Rng): boolean {
  const ends = maze_dead_ends(p)
  const least = MAZE_MIN_ITEMS
  if (ends.length < least) return false
  const quota = Math.min(div(ends.length + 3, 4), ends.length - least)
  let opened = 0
  const lobby = at(p.rooms, 0).at
  for (let neck = maze_bottleneck(p, lobby, goal); neck !== null; neck = maze_bottleneck(p, lobby, goal)) {
    const near = maze_walk(p, lobby, neck)
    // Walls between the two sides of the bottleneck, those of dead ends if there are any.
    let ties: number[] = []
    const end_ties: number[] = []
    for (let b = 0; b < near.length; b++) {
      if (!maze_is_corridor(p, b) || at(near, b) >= 0 || b === neck) continue
      for (let d = 0; d < 4; d++) {
        const to = maze_step(p.n, b, d)
        if (!maze_is_corridor(p, to) || at(near, to) < 0) continue
        const blind = maze_ways(p, b) === 1
        const blind_to = maze_ways(p, to) === 1
        if (!blind && !blind_to) ties.push(b * 4 + d)
        if (blind !== blind_to) end_ties.push(b * 4 + d)
      }
    }
    // Only so many dead ends may go; after that, walls between corridors do.
    if (opened < quota && end_ties.length > 0) {
      opened += 1
      ties = end_ties
    }
    if (ties.length === 0) return false
    maze_toggle_tie(p, at(ties, maze_pick(rng, ties.length)))
  }
  const rest = maze_dead_ends(p)
  maze_shuffle(rest, rng)
  for (const b of rest) {
    if (opened === quota) break
    const ways: number[] = []
    for (let d = 0; d < 4; d++) {
      const to = maze_step(p.n, b, d)
      if (maze_is_corridor(p, to) && !maze_linked(p, b, d) && maze_ways(p, to) > 1) ways.push(d)
    }
    if (ways.length === 0) continue
    maze_toggle(p, b, at(ways, maze_pick(rng, ways.length)))
    opened += 1
  }
  return opened === quota && maze_dead_ends(p).length >= least
}

/** Whether the wall round the maze is next to `b`. */
function maze_on_edge(p: MazePlan, b: number): boolean {
  const c = b % p.n
  const r = div(b, p.n)
  return c === 1 || r === 1 || c === p.n - 2 || r === p.n - 2
}

/** The corridor blocks along the outer wall that are far enough from the lobby for the exit, farthest first. */
function maze_edge_by_distance(p: MazePlan, rng: Rng): number[] {
  const far = maze_walk(p, at(p.rooms, 0).at, null)
  let longest = 0
  for (const steps of far) longest = Math.max(longest, steps)
  const edge: number[] = []
  for (let b = 0; b < far.length; b++) {
    if (maze_is_corridor(p, b) && maze_on_edge(p, b) && at(far, b) * 100 >= longest * MAZE_EXIT_PERCENT) edge.push(b)
  }
  maze_shuffle(edge, rng)
  // Equals keep their order.
  edge.sort((a, b) => at(far, b) - at(far, a))
  return edge
}

/**
 * Puts the exit on the edge block farthest from the lobby that has two separate ways there and leaves room for the
 * breakers.
 */
function maze_place_exit(p: MazePlan, rng: Rng): boolean {
  for (const b of maze_edge_by_distance(p, rng)) {
    if (maze_ways(p, b) === 1 || maze_bottleneck(p, at(p.rooms, 0).at, b) !== null) continue
    const sides: number[] = []
    for (let d = 0; d < 4; d++) if (at(p.room_at, maze_step(p.n, b, d)) === MAZE_SOLID) sides.push(d)
    const side = at(sides, maze_pick(rng, sides.length))
    if (maze_place_breakers(p, maze_door_cells(p.n, b, side), rng)) {
      p.exit = b
      p.exit_side = side
      return true
    }
  }
  return false
}

/**
 * Picks a wall for the breaker of each breaker room such that all are far enough from each other and from the exit.
 */
function maze_place_breakers(p: MazePlan, exit: readonly Cell[], rng: Rng): boolean {
  const first = maze_pick(rng, 64)
  for (let i = 0; i < 64; i++) {
    // Two bits for the wall of each room.
    let walls = (first + i) % 64
    const spots: Cell[] = []
    for (const room of p.rooms) {
      if (room.kind !== ROOM_BREAKER) continue
      const spot = maze_breaker_cell(p.n, room.at, walls % 4)
      walls = div(walls, 4)
      if (exit.every((e) => maze_apart(spot, e)) && spots.every((other) => maze_apart(spot, other))) spots.push(spot)
    }
    if (spots.length === 3) {
      p.breakers = spots
      return true
    }
  }
  return false
}

export function maze_apart(a: Cell, b: Cell): boolean {
  const dc = a.c - b.c
  const dr = a.r - b.r
  return dc * dc + dr * dr >= MAZE_BREAKER_GAP * MAZE_BREAKER_GAP
}

/** The top left cell of the floor in block `b`; for the top left block of a room, of its floor. */
export function maze_floor_at(n: number, b: number): Cell {
  return { c: (b % n) * MAZE_BLOCK + MAZE_WALL, r: div(b, n) * MAZE_BLOCK + MAZE_WALL }
}

/** The floor cell by the middle of wall `side` of the room at block `b`. Doorways are nearer the corners. */
function maze_breaker_cell(n: number, b: number, side: number): Cell {
  return maze_wall_cell(maze_floor_at(n, b), side, MAZE_ROOM / 2 - 1)
}

/** The `i`th floor cell along wall `side` of the room whose floor starts at `from`. */
function maze_wall_cell(from: Cell, side: number, i: number): Cell {
  const last = MAZE_ROOM - 1
  if (side === 0) return { c: from.c + last, r: from.r + i }
  if (side === 1) return { c: from.c + i, r: from.r + last }
  if (side === 2) return { c: from.c, r: from.r + i }
  return { c: from.c + i, r: from.r }
}

/** The first row of wall cells on side `d` of the floor in block `b`. */
export function maze_door_cells(n: number, b: number, d: number): Cell[] {
  let { c, r } = maze_floor_at(n, b)
  if (d === 0) c += MAZE_WIDE
  else if (d === 2) c -= 1
  if (d === 1) r += MAZE_WIDE
  else if (d === 3) r -= 1
  // Along the wall.
  const dc = d % 2 === 1 ? 1 : 0
  const dr = 1 - dc
  return [0, 1, 2, 3].map((i) => ({ c: c + i * dc, r: r + i * dr }))
}

// The drawing.

export function maze_paint(kinds: Uint8Array, side: number, from: Cell, w: number, h: number, kind: number): void {
  for (let r = from.r; r < from.r + h; r++) {
    for (let c = from.c; c < from.c + w; c++) put(kinds, r * side + c, kind)
  }
}

/**
 * The plan in cells, with everything that stands in it; null when too few places are fit for the ghost to start from, or
 * too many for it to wander to.
 */
function maze_draw(p: MazePlan, seed: bigint, rng: Rng): MallMap | null {
  const side = p.n * MAZE_BLOCK
  const kinds = new Uint8Array(side * side).fill(WALL)
  for (let b = 0; b < p.links.length; b++) {
    if (at(p.room_at, b) === MAZE_SOLID) continue
    const { c, r } = maze_floor_at(p.n, b)
    maze_paint(kinds, side, { c, r }, MAZE_WIDE, MAZE_WIDE, FLOOR)
    if (maze_linked(p, b, 0)) maze_paint(kinds, side, { c: c + MAZE_WIDE, r }, 2 * MAZE_WALL, MAZE_WIDE, FLOOR)
    if (maze_linked(p, b, 1)) maze_paint(kinds, side, { c, r: r + MAZE_WIDE }, MAZE_WIDE, 2 * MAZE_WALL, FLOOR)
    if (!maze_is_corridor(p, b)) continue
    // Every other block along a corridor has a light, and every dead end an item.
    if (((b % p.n) + div(b, p.n)) % 2 === 0) maze_paint(kinds, side, { c: c + 1, r: r + 1 }, 1, 1, LIGHT)
    if (maze_ways(p, b) === 1) maze_paint(kinds, side, { c: c + 2, r: r + 2 }, 1, 1, ITEM)
  }
  for (const e of maze_door_cells(p.n, p.exit, p.exit_side)) maze_paint(kinds, side, e, 1, 1, EXIT)
  const rooms = maze_draw_rooms(p, kinds, side, rng)
  maze_draw_spawns(p, kinds, rooms, rng)
  const m = map_from_cells(Number(seed & 0xffffffffn), MAZE_CELL, side, side, kinds, rooms, seed)
  if (m.entity_spawns.length < MAZE_MIN_SPAWNS || m.wander.length > MAZE_MAX_WANDER) return null
  return m
}

/**
 * The rooms' floors and what is in them: two lights and two stretches of cover each, the players' places and the gates in
 * the lobby, and the breakers.
 */
function maze_draw_rooms(p: MazePlan, kinds: Uint8Array, side: number, rng: Rng): Room[] {
  const rooms: Room[] = []
  for (const [i, planned] of p.rooms.entries()) {
    const { c, r } = maze_floor_at(p.n, planned.at)
    maze_paint(kinds, side, { c, r }, MAZE_ROOM, MAZE_ROOM, FLOOR)
    rooms.push({ id: i, kind: planned.kind, c, r, w: MAZE_ROOM, h: MAZE_ROOM })
    for (const k of [3, 8]) maze_paint(kinds, side, { c: c + k, r: r + k }, 1, 1, LIGHT)
    if (planned.kind !== ROOM_LOBBY) continue
    for (const [dc, dr] of [[4, 4], [7, 4], [4, 7], [7, 7]] as const) {
      maze_paint(kinds, side, { c: c + dc, r: r + dr }, 1, 1, PLAYER)
    }
    for (const b of maze_room_blocks(p.n, planned.at)) {
      for (let d = 0; d < 4; d++) {
        if (!maze_linked(p, b, d) || !maze_is_corridor(p, maze_step(p.n, b, d))) continue
        for (const g of maze_door_cells(p.n, b, d)) maze_paint(kinds, side, g, 1, 1, GATE)
      }
    }
  }
  for (const spot of p.breakers) maze_paint(kinds, side, spot, 1, 1, BREAKER)
  for (const room of rooms) maze_draw_cover(kinds, side, { c: room.c, r: room.r }, rng)
  return rooms
}

/** Two stretches of 3 to 5 cover cells, each against a wall of its own, clear of doorways. */
function maze_draw_cover(kinds: Uint8Array, side: number, from: Cell, rng: Rng): void {
  const walls = [0, 1, 2, 3]
  maze_shuffle(walls, rng)
  let drawn = 0
  for (const wall of walls) {
    for (let t = 0; t < MAZE_ROOM_TRIES; t++) {
      const len = 3 + maze_pick(rng, 3)
      const first = maze_pick(rng, MAZE_ROOM - len + 1)
      let clear = true
      for (let i = first; i < first + len; i++) {
        const c = maze_wall_cell(from, wall, i)
        const behind = { c: c.c + at(MAZE_DC, wall), r: c.r + at(MAZE_DR, wall) }
        if (at(kinds, c.r * side + c.c) !== FLOOR || at(kinds, behind.r * side + behind.c) !== WALL) clear = false
      }
      if (!clear) continue
      for (let i = first; i < first + len; i++) maze_paint(kinds, side, maze_wall_cell(from, wall, i), 1, 1, COVER)
      drawn += 1
      break
    }
    if (drawn === 2) return
  }
}

/**
 * Places for the ghost to start from, far from the lobby and out of its sight: in dead ends, then wherever a corridor
 * stops running straight on.
 */
function maze_draw_spawns(p: MazePlan, kinds: Uint8Array, rooms: readonly Room[], rng: Rng): void {
  const side = p.n * MAZE_BLOCK
  const lobby = at(rooms, 0)
  const m = map_from_cells(0, MAZE_CELL, side, side, kinds.slice(), [...rooms], 0n)
  const far = maze_cells_from(m, maze_room_cells(m, lobby), MAZE_DOORS_OPEN)
  const spots = maze_dead_ends(p)
  maze_shuffle(spots, rng)
  const turns: number[] = []
  for (let b = 0; b < p.links.length; b++) {
    if (!maze_is_corridor(p, b) || maze_ways(p, b) === 1) continue
    for (let d = 0; d < 4; d++) {
      if (maze_linked(p, b, d) && !maze_linked(p, b, (d + 2) % 4)) {
        turns.push(b)
        break
      }
    }
  }
  maze_shuffle(turns, rng)
  spots.push(...turns)
  let placed = 0
  for (const b of spots) {
    if (placed === MAZE_MAX_SPAWNS) return
    const floor = maze_floor_at(p.n, b)
    const c = { c: floor.c + 2, r: floor.r + 1 }
    if (at(far, path_index(m, c)) < MAZE_SPAWN_STEPS || maze_in_sight(m, path_centre(m, c), lobby)) continue
    maze_paint(kinds, side, c, 1, 1, ENTITY)
    placed += 1
  }
}

// The printing.

/** One line of text per row of cells. */
export function maze_ascii(m: MallMap): string {
  return maze_rows(m).join('\n')
}

function maze_rows(m: MallMap): string[] {
  const rows: string[] = []
  // Every kind of cell is an ASCII character.
  for (let r = 0; r < m.h; r++) rows.push(String.fromCharCode(...m.kinds.subarray(r * m.w, (r + 1) * m.w)))
  return rows
}

/** The map as a file that `parse_map` reads. */
export function maze_json(m: MallMap): string {
  const cells = maze_rows(m).map((row) => `    "${row}"`).join(',\n')
  const floors = m.rooms
    .map(({ id, kind, c, r, w, h }) => `    ${JSON.stringify({ id, kind, c, r, w, h })}`)
    .join(',\n')
  return `{\n  "id": ${m.id},\n  "seed": ${m.seed},\n  "cell": ${f32_show(m.cell)},\n  "w": ${m.w},\n  "h": ${m.h},\n`
    + `  "rows": [\n${cells}\n  ],\n  "rooms": [\n${floors}\n  ]\n}\n`
}
