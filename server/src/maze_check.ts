// Whether a map is a maze worth playing: the guarantees every generated one is held to, checked from its cells alone, so
// that a mistake in the planning or the drawing cannot pass unseen.
import {
  ITEM, ROOM_LOBBY, blocked, cell_of, line_clear, room_fits, type Cell, type Doors, type MallMap, type Room, type Vec2,
} from './map.ts'
import {
  MAZE_BLOCK, MAZE_CORRIDOR, MAZE_DC, MAZE_DR, MAZE_ROOM, MAZE_SOLID, MAZE_WIDE, maze_apart, maze_bottleneck,
  type MazePlan,
} from './maze.ts'
import { at, div, put } from './num.ts'
import { path_cell_at, path_centre, path_index } from './path.ts'

export const MAZE_MIN_ITEMS = 8
export const MAZE_MIN_SPAWNS = 6
/** Steps from cell to cell between a ghost spawn and the nearest lobby cell. */
export const MAZE_SPAWN_STEPS = 40
/** Cells, in a straight line, from a breaker to another one or to the exit. */
export const MAZE_BREAKER_GAP = 24
/** How far the exit is from the lobby, as a percentage of the farthest cell's distance. */
export const MAZE_EXIT_PERCENT = 60

export const MAZE_DOORS_OPEN: Doors = { gate: true, exit: true }
export const MAZE_GATE_SHUT: Doors = { gate: false, exit: true }
export const MAZE_EXIT_SHUT: Doors = { gate: true, exit: false }

/** What is wrong with a maze: the first guarantee, in this order, that it breaks. */
export type MazeFault =
  /** Not a square of whole blocks with a lobby, 4 players, 3 breakers and one exit of 4 cells. */
  | 'BadShape'
  /** A cell that cannot be walked to with every door open. */
  | 'CutOff'
  /** The way through is somewhere less than 4 cells wide. */
  | 'Narrow'
  /** The closed gate leaves a way out of the lobby, or the lobby is not the size of a room. */
  | 'LobbyOpen'
  /** A breaker that can only be reached through the exit. */
  | 'BreakerBehindExit'
  /** A breaker less than 24 cells from another or from the exit. */
  | 'BreakersClose'
  /** The exit is less than 60 % as far from the lobby as the farthest cell. */
  | 'ExitNear'
  /** Some one block lies on every way from the lobby to the exit. */
  | 'OneRoute'
  /** Fewer than 8 item cells. */
  | 'FewItems'
  /** Fewer than 6 ghost spawns. */
  | 'FewSpawns'
  /** A ghost spawn less than 40 steps from the lobby. */
  | 'SpawnNear'
  /** A ghost spawn with a clear line to a lobby cell. */
  | 'SpawnInSight'

export function maze_valid(m: MallMap): boolean {
  return maze_fault(m) === null
}

export function maze_fault(m: MallMap): MazeFault | null {
  const lobby = maze_shape(m)
  if (lobby === null) return 'BadShape'
  const inside = maze_room_cells(m, lobby)
  const far = maze_cells_from(m, inside, MAZE_DOORS_OPEN)
  let longest = 0
  for (let i = 0; i < far.length; i++) {
    longest = Math.max(longest, at(far, i))
    if (at(far, i) < 0 && !blocked(m, path_cell_at(m, i), MAZE_DOORS_OPEN)) return 'CutOff'
  }
  if (!maze_wide(m)) return 'Narrow'

  // Were the rectangle larger than the room, what lies outside the gate would pass for inside.
  if (lobby.w !== MAZE_ROOM || lobby.h !== MAZE_ROOM) return 'LobbyOpen'
  const shut_in = maze_cells_from(m, inside, MAZE_GATE_SHUT)
  for (const steps of shut_in) {
    if (steps > 0) return 'LobbyOpen'
  }
  const no_exit = maze_cells_from(m, inside, MAZE_EXIT_SHUT)
  for (const spot of m.breakers) {
    if (at(no_exit, path_index(m, cell_of(m, spot))) < 0) return 'BreakerBehindExit'
  }
  for (const [i, spot] of m.breakers.entries()) {
    const b = cell_of(m, spot)
    for (const e of m.exit_cells) if (!maze_apart(b, e)) return 'BreakersClose'
    for (let k = 0; k < i; k++) if (!maze_apart(b, cell_of(m, at(m.breakers, k)))) return 'BreakersClose'
  }

  for (const e of m.exit_cells) {
    if (at(far, path_index(m, e)) * 100 < longest * MAZE_EXIT_PERCENT) return 'ExitNear'
  }
  const p = maze_read_plan(m)
  if (maze_bottleneck(p, at(p.rooms, 0).at, p.exit) !== null) return 'OneRoute'

  if (maze_count(m, ITEM) < MAZE_MIN_ITEMS) return 'FewItems'
  if (m.entity_spawns.length < MAZE_MIN_SPAWNS) return 'FewSpawns'
  for (const spot of m.entity_spawns) {
    if (at(far, path_index(m, cell_of(m, spot))) < MAZE_SPAWN_STEPS) return 'SpawnNear'
    if (maze_in_sight(m, spot, lobby)) return 'SpawnInSight'
  }
  return null
}

/** The lobby, if the map has the shape and the parts of a maze. */
export function maze_shape(m: MallMap): Room | null {
  if (m.w !== m.h || m.w % MAZE_BLOCK !== 0 || m.w < 5 * MAZE_BLOCK) return null
  // Solid all round, so that no walk below has to look over the edge.
  for (let i = 0; i < m.w; i++) {
    for (const c of [{ c: i, r: 0 }, { c: i, r: m.h - 1 }, { c: 0, r: i }, { c: m.w - 1, r: i }]) {
      if (!blocked(m, c, MAZE_DOORS_OPEN)) return null
    }
  }
  if (m.spawns.length !== 4 || m.breakers.length !== 3 || m.exit_cells.length !== 4) return null
  // In row-major order, so the ends of a straight run are first and last.
  const first = at(m.exit_cells, 0)
  const last = at(m.exit_cells, 3)
  if ((last.c - first.c !== 3 || last.r !== first.r) && (last.r - first.r !== 3 || last.c !== first.c)) return null
  let lobby: Room | null = null
  for (const room of m.rooms) {
    if (!room_fits(room, m.w, m.h)) return null
    if (room.kind === ROOM_LOBBY) {
      if (lobby !== null) return null
      lobby = room
    }
  }
  if (lobby === null) return null
  for (const p of m.spawns) {
    const c = cell_of(m, p)
    if (c.c < lobby.c || c.r < lobby.r || c.c >= lobby.c + lobby.w || c.r >= lobby.r + lobby.h) return null
  }
  return lobby
}

export function maze_count(m: MallMap, kind: number): number {
  let n = 0
  for (const k of m.kinds) if (k === kind) n += 1
  return n
}

export function maze_room_cells(m: MallMap, room: Room): number[] {
  const cells: number[] = []
  for (let r = room.r; r < room.r + room.h; r++) {
    for (let c = room.c; c < room.c + room.w; c++) cells.push(path_index(m, { c, r }))
  }
  return cells
}

/** 4-way steps from the nearest cell of `from` to every cell; -1 for blocked ones and those out of reach. */
export function maze_cells_from(m: MallMap, from: readonly number[], doors: Doors): Int32Array {
  const far = new Int32Array(m.kinds.length).fill(-1)
  const queue: number[] = []
  for (const i of from) {
    if (blocked(m, path_cell_at(m, i), doors)) continue
    put(far, i, 0)
    queue.push(i)
  }
  let next = 0
  while (next < queue.length) {
    const i = at(queue, next)
    next += 1
    const here = path_cell_at(m, i)
    for (let d = 0; d < 4; d++) {
      const there = { c: here.c + at(MAZE_DC, d), r: here.r + at(MAZE_DR, d) }
      if (blocked(m, there, doors)) continue
      const to = path_index(m, there)
      if (at(far, to) >= 0) continue
      put(far, to, at(far, i) + 1)
      queue.push(to)
    }
  }
  return far
}

/**
 * Whether a square of 4 x 4 cells slid about from the first player's place gets to cover every open cell, which is to
 * say that no way through is narrower than that.
 */
export function maze_wide(m: MallMap): boolean {
  const size = m.kinds.length
  // Whether the square with its top left corner on each cell is open.
  const fits = new Uint8Array(size)
  // Open cells in a row from this one up, by column.
  const above = new Int32Array(m.w)
  for (let r = 0; r < m.h; r++) {
    // Columns in a row, up to this one, that are open over the height of the square.
    let run = 0
    for (let c = 0; c < m.w; c++) {
      put(above, c, blocked(m, { c, r }, MAZE_DOORS_OPEN) ? 0 : at(above, c) + 1)
      run = at(above, c) >= MAZE_WIDE ? run + 1 : 0
      if (run >= MAZE_WIDE) put(fits, path_index(m, { c: c - MAZE_WIDE + 1, r: r - MAZE_WIDE + 1 }), 1)
    }
  }
  const start = cell_of(m, at(m.spawns, 0))
  const covered = new Uint8Array(size)
  const stack: Cell[] = []
  for (let r = Math.max(0, start.r - MAZE_WIDE + 1); r <= start.r; r++) {
    for (let c = Math.max(0, start.c - MAZE_WIDE + 1); c <= start.c; c++) stack.push({ c, r })
  }
  for (let q = stack.pop(); q !== undefined; q = stack.pop()) {
    const i = path_index(m, q)
    // Cleared when visited. The outermost cells are solid, so no square reaches them.
    if (!at(fits, i)) continue
    put(fits, i, 0)
    for (let r = q.r; r < q.r + MAZE_WIDE; r++) {
      for (let c = q.c; c < q.c + MAZE_WIDE; c++) put(covered, path_index(m, { c, r }), 1)
    }
    for (let d = 0; d < 4; d++) stack.push({ c: q.c + at(MAZE_DC, d), r: q.r + at(MAZE_DR, d) })
  }
  for (let i = 0; i < size; i++) {
    if (!at(covered, i) && !blocked(m, path_cell_at(m, i), MAZE_DOORS_OPEN)) return false
  }
  return true
}

/**
 * The plan as the cells show it: a block is open if any of its cells is, and two blocks are linked where open cells of
 * theirs meet. Only `rooms` is taken at its word. `rooms[0]` is the lobby.
 */
export function maze_read_plan(m: MallMap): MazePlan {
  const n = div(m.w, MAZE_BLOCK)
  const p: MazePlan = {
    n,
    room_at: new Int32Array(n * n).fill(MAZE_SOLID),
    links: new Uint8Array(n * n),
    rooms: [],
    exit: 0,
    exit_side: 0,
    breakers: [],
  }
  for (let i = 0; i < m.kinds.length; i++) {
    const c = path_cell_at(m, i)
    if (blocked(m, c, MAZE_DOORS_OPEN)) continue
    const b = maze_block_of(n, c)
    put(p.room_at, b, MAZE_CORRIDOR)
    for (let d = 0; d < 4; d++) {
      const next = { c: c.c + at(MAZE_DC, d), r: c.r + at(MAZE_DR, d) }
      if (maze_block_of(n, next) !== b && !blocked(m, next, MAZE_DOORS_OPEN)) {
        put(p.links, b, at(p.links, b) | (1 << d))
      }
    }
  }
  for (const [i, room] of m.rooms.entries()) {
    for (const c of maze_room_cells(m, room)) put(p.room_at, maze_block_of(n, path_cell_at(m, c)), i)
    if (room.kind === ROOM_LOBBY) p.rooms.push({ kind: room.kind, at: maze_block_of(n, { c: room.c, r: room.r }) })
  }
  p.exit = maze_block_of(n, at(m.exit_cells, 0))
  return p
}

export function maze_block_of(n: number, c: Cell): number {
  return div(c.r, MAZE_BLOCK) * n + div(c.c, MAZE_BLOCK)
}

/** Whether there is a clear line from `spot` to the middle of any cell of `room`, all doors open. */
export function maze_in_sight(m: MallMap, spot: Vec2, room: Room): boolean {
  for (const i of maze_room_cells(m, room)) {
    if (line_clear(m, spot, path_centre(m, path_cell_at(m, i)), MAZE_DOORS_OPEN)) return true
  }
  return false
}
