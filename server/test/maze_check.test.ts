// One test for each thing that can be wrong with a maze, each on a good one with
// that one thing spoilt.
import { expect, test } from 'vitest'
import {
  BREAKER, ENTITY, EXIT, FLOOR, GATE, ITEM, PLAYER, ROOM_LOBBY, ROOM_PLAIN, WALL, cell_of, type MallMap,
} from '../src/map.ts'
import {
  MAZE_DC, MAZE_DR, generate_maze, maze_dead_ends, maze_door_cells, maze_floor_at, maze_is_corridor, maze_linked,
  maze_paint,
} from '../src/maze.ts'
import {
  maze_cells_from, maze_count, maze_fault, maze_in_sight, maze_read_plan, maze_room_cells,
} from '../src/maze_check.ts'
import { at } from '../src/num.ts'
import { path_cell_at, path_centre, path_index } from '../src/path.ts'
import { MAP_TEST_OPEN, maze_test_fill, maze_test_with } from './helpers.ts'

/** `m` with all but the first `keep` of its `from` cells made `to`. */
function maze_test_swap(m: MallMap, from: number, to: number, keep: number): MallMap {
  let left = keep
  return maze_test_with(m, m.kinds.map((kind) => (kind !== from || left-- > 0 ? kind : to)))
}

/** `m` with its exit on side `d` of block `b` instead. */
function maze_test_move_exit(m: MallMap, b: number, d: number): MallMap {
  const { kinds } = maze_test_swap(m, EXIT, WALL, 0)
  for (const c of maze_door_cells(m.w / 8, b, d)) maze_paint(kinds, m.w, c, 1, 1, EXIT)
  return maze_test_with(m, kinds)
}

/** The block of the first dead end, and the side it is open on. */
function maze_test_dead_end(m: MallMap): [end: number, d: number] {
  const p = maze_read_plan(m)
  const end = at(maze_dead_ends(p), 0)
  for (let d = 0; d < 4; d++) if (maze_linked(p, end, d)) return [end, d]
  throw new Error('a dead end with no way in')
}

/** Steps from the lobby. */
const from_lobby = (m: MallMap): Int32Array => maze_cells_from(m, maze_room_cells(m, at(m.rooms, 0)), MAP_TEST_OPEN)

test('maze fault: not the shape of a maze', () => {
  const m = generate_maze(1n, 9)
  expect(maze_fault(maze_test_swap(m, PLAYER, FLOOR, 3))).toBe('BadShape')
  expect(maze_fault(maze_test_swap(m, BREAKER, FLOOR, 2))).toBe('BadShape')
  expect(maze_fault(maze_test_swap(m, EXIT, WALL, 3))).toBe('BadShape')
  // An opening in the very edge of the grid.
  expect(maze_fault(maze_test_fill(m, { c: 0, r: 0 }, 4, 4, FLOOR))).toBe('BadShape')
  // A player outside the lobby, no lobby, two of them, a room off the grid.
  const astray = maze_test_swap(maze_test_swap(m, PLAYER, FLOOR, 3), ITEM, PLAYER, 7)
  expect(maze_fault(astray)).toBe('BadShape')
  const none = generate_maze(1n, 9)
  none.rooms[0]!.kind = ROOM_PLAIN
  expect(maze_fault(none)).toBe('BadShape')
  const two = generate_maze(1n, 9)
  two.rooms[1]!.kind = ROOM_LOBBY
  expect(maze_fault(two)).toBe('BadShape')
  const off = generate_maze(1n, 9)
  off.rooms[4]!.c = 70
  expect(maze_fault(off)).toBe('BadShape')
})

test('maze fault: a cell that cannot be reached', () => {
  // A pocket in the outer wall.
  expect(maze_fault(maze_test_fill(generate_maze(1n, 9), { c: 2, r: 2 }, 4, 4, FLOOR))).toBe('CutOff')
})

test('maze fault: a way 3 cells wide', () => {
  const m = generate_maze(1n, 9)
  const [end, d] = maze_test_dead_end(m)
  const mouth = maze_door_cells(9, end, d)
  expect(maze_fault(maze_test_fill(m, at(mouth, 0), 1, 1, WALL))).toBe('Narrow')
  expect(maze_fault(maze_test_fill(m, at(mouth, 3), 1, 1, WALL))).toBe('Narrow')
})

test('maze fault: a lobby with a gate missing', () => {
  const m = generate_maze(1n, 9)
  const gates = maze_count(m, GATE)
  expect(gates).toBe(8)
  expect(maze_fault(maze_test_swap(m, GATE, FLOOR, gates - 1))).toBe('LobbyOpen')
})

test('maze fault: a lobby said to be larger or smaller than its room', () => {
  // Sealed as it is, a rectangle reaching out past the gates would hide one that was not.
  for (const [c, r, w, h] of [[-2, -2, 20, 20], [0, 0, 13, 12], [0, 0, 12, 13], [0, 0, 11, 12]] as const) {
    const m = generate_maze(1n, 9)
    const lobby = at(m.rooms, 0)
    lobby.c += c
    lobby.r += r
    lobby.w = w
    lobby.h = h
    expect(maze_fault(m)).toBe('LobbyOpen')
  }
})

test('maze fault: a breaker behind the exit', () => {
  const m = generate_maze(1n, 9)
  // The exit across the mouth of a dead end, and a breaker in place of the item there.
  const [end, d] = maze_test_dead_end(m)
  const floor = maze_floor_at(9, end)
  const moved = maze_test_move_exit(maze_test_swap(m, BREAKER, FLOOR, 2), end, d)
  const behind = maze_test_fill(moved, { c: floor.c + 2, r: floor.r + 2 }, 1, 1, BREAKER)
  expect(maze_fault(behind)).toBe('BreakerBehindExit')
})

test('maze fault: breakers too close to each other, or to the exit', () => {
  const m = generate_maze(1n, 9)
  const two = maze_test_swap(m, BREAKER, FLOOR, 2)
  const beside = cell_of(m, at(m.breakers, 0))
  const near = maze_test_fill(two, { c: beside.c - 1, r: beside.r }, 1, 1, BREAKER)
  expect(maze_fault(near)).toBe('BreakersClose')
  // On the corridor side of the exit door.
  const p = maze_read_plan(m)
  const by_exit = maze_test_fill(two, maze_floor_at(9, p.exit), 1, 1, BREAKER)
  expect(maze_fault(by_exit)).toBe('BreakersClose')
})

test('maze fault: an exit near the lobby', () => {
  const m = generate_maze(1n, 13)
  const p = maze_read_plan(m)
  let found = 0
  for (let b = 0; b < p.links.length; b++) {
    if (!maze_is_corridor(p, b)) continue
    for (let d = 0; d < 4; d++) {
      if (maze_linked(p, b, d)) continue
      const moved = maze_test_move_exit(m, b, d)
      const far = maze_cells_from(moved, maze_room_cells(m, at(m.rooms, 0)), MAP_TEST_OPEN)
      const longest = Math.max(0, ...far)
      const least = Math.min(longest, ...moved.exit_cells.map((e) => at(far, path_index(m, e))))
      const fault = maze_fault(moved)
      if (fault === 'ExitNear') found += 1
      // Exactly where it is under 60 %, unless something checked earlier is wrong as well.
      if (fault !== 'BreakersClose') expect(fault === 'ExitNear').toBe(least * 10 < longest * 6)
    }
  }
  expect(found).toBeGreaterThan(0)
})

test('maze fault: one way only from the lobby to the exit', () => {
  const m = generate_maze(1n, 9)
  const p = maze_read_plan(m)
  // The exit's block with one of its ways walled up: nothing is out of reach, but its neighbour on the other side is on
  // every way there.
  let found = false
  for (let d = 0; d < 4; d++) {
    if (!maze_linked(p, p.exit, d)) continue
    const kinds = m.kinds.slice()
    for (const c of maze_door_cells(9, p.exit, d)) {
      for (let k = 0; k < 4; k++) {
        maze_paint(kinds, m.w, { c: c.c + k * at(MAZE_DC, d), r: c.r + k * at(MAZE_DR, d) }, 1, 1, WALL)
      }
    }
    if (maze_fault(maze_test_with(m, kinds)) === 'OneRoute') found = true
  }
  expect(found).toBe(true)
})

test('maze fault: 7 items', () => {
  const m = generate_maze(1n, 9)
  expect(maze_fault(maze_test_swap(m, ITEM, FLOOR, 8))).toBeNull()
  expect(maze_fault(maze_test_swap(m, ITEM, FLOOR, 7))).toBe('FewItems')
})

test('maze fault: 5 ghost spawns', () => {
  const m = generate_maze(1n, 9)
  expect(maze_fault(maze_test_swap(m, ENTITY, FLOOR, 6))).toBeNull()
  expect(maze_fault(maze_test_swap(m, ENTITY, FLOOR, 5))).toBe('FewSpawns')
})

test('maze fault: a ghost spawn 39 steps from the lobby', () => {
  const m = generate_maze(1n, 13)
  let tried = 0
  for (const [i, steps] of from_lobby(m).entries()) {
    if (m.kinds[i] !== FLOOR || (steps !== 39 && steps !== 40)) continue
    const c = path_cell_at(m, i)
    // At 40 it is far enough, if out of sight.
    if (steps === 40 && maze_in_sight(m, path_centre(m, c), at(m.rooms, 0))) continue
    expect(maze_fault(maze_test_fill(m, c, 1, 1, ENTITY))).toBe(steps === 39 ? 'SpawnNear' : null)
    tried += 1
  }
  expect(tried).toBeGreaterThan(1)
})

test('maze fault: a ghost spawn that sees into the lobby', () => {
  // Far enough and still in sight takes a long straight corridor from a gate, which few have.
  for (let seed = 1n; seed <= 300n; seed++) {
    const m = generate_maze(seed, 13)
    for (const [i, steps] of from_lobby(m).entries()) {
      if (m.kinds[i] !== FLOOR || steps < 40 || steps > 45) continue
      const c = path_cell_at(m, i)
      if (!maze_in_sight(m, path_centre(m, c), at(m.rooms, 0))) continue
      expect(maze_fault(maze_test_fill(m, c, 1, 1, ENTITY))).toBe('SpawnInSight')
      return
    }
  }
  expect.unreachable('no maze has such a place')
})
