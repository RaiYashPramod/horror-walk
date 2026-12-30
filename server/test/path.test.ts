import { expect, test } from 'vitest'
import { blocked, cell_of, dist, parse_map, type Doors, type MallMap, type Vec2 } from '../src/map.ts'
import { generate_maze } from '../src/maze.ts'
import { maze_cells_from, maze_room_cells } from '../src/maze_check.ts'
import { at as item, f } from '../src/num.ts'
import {
  PATH_MAX_EXPANSIONS, find_path, nearest_open, path_cell_at, path_centre, path_search,
} from '../src/path.ts'
import { MAP_TEST_OPEN, MAP_TEST_SHUT, at, check } from './helpers.ts'

/**
 * 8 x 5: a wall splits the left and right halves except along the bottom row, and the pocket at (6, 1) is sealed.
 */
function path_test_walled(): MallMap {
  return path_test_map([
    '########',
    '#..##.##',
    '#..#####',
    '#......#',
    '########',
  ])
}

/** A map from its rows, all of the first row's length. */
function path_test_map(rows: string[]): MallMap {
  return parse_map(JSON.stringify({ id: 1, cell: 0.5, w: item(rows, 0).length, h: rows.length, rows }))
}

const path_test_mid = (c: number, r: number): Vec2 => at((c + 0.5) * 0.5, (r + 0.5) * 0.5)

/** Every step goes to an open neighbouring cell centre and cuts no blocked corner. */
function path_test_check(m: MallMap, from: Vec2, path: Vec2[], doors: Doors): void {
  let prev = cell_of(m, from)
  for (const p of path) {
    const c = cell_of(m, p)
    expect(blocked(m, c, doors)).toBe(false)
    expect(p).toEqual({ x: (c.c + 0.5) * m.cell, z: (c.r + 0.5) * m.cell })
    expect(Math.abs(c.c - prev.c)).toBeLessThanOrEqual(1)
    expect(Math.abs(c.r - prev.r)).toBeLessThanOrEqual(1)
    expect(blocked(m, { c: c.c, r: prev.r }, doors)).toBe(false)
    expect(blocked(m, { c: prev.c, r: c.r }, doors)).toBe(false)
    prev = c
  }
}

function path_test_length(from: Vec2, path: Vec2[]): number {
  let total = 0
  let prev = from
  for (const p of path) {
    total = f(total + dist(prev, p))
    prev = p
  }
  return total
}

test('a path around a wall is longer than the straight line and stays on open cells', () => {
  const m = path_test_walled()
  const out: Vec2[] = []
  const from = path_test_mid(2, 1)
  const to = path_test_mid(5, 3)
  expect(find_path(m, from, to, MAP_TEST_OPEN, out)).toBe(true)
  path_test_check(m, from, out, MAP_TEST_OPEN)
  expect(out.at(-1)).toEqual(to)
  expect(path_test_length(from, out)).toBeGreaterThan(dist(from, to))
  // The start cell is not a waypoint.
  expect(cell_of(m, item(out, 0))).not.toEqual({ c: 2, r: 1 })
})

test('an unreachable or unresolvable end returns false and clears out', () => {
  const m = path_test_walled()
  const out = [path_test_mid(1, 1)]
  expect(find_path(m, path_test_mid(1, 1), path_test_mid(5, 1), MAP_TEST_OPEN, out)).toBe(false)
  expect(out).toEqual([])
  for (const p of [path_test_mid(0, 0), at(NaN, 0.75), at(1.0e30, 0.75), at(-3, Infinity)]) {
    expect(find_path(m, path_test_mid(1, 1), p, MAP_TEST_OPEN, out)).toBe(false)
    expect(find_path(m, p, path_test_mid(1, 1), MAP_TEST_OPEN, out)).toBe(false)
    expect(out).toEqual([])
  }
})

test('a diagonal step needs both cells beside it', () => {
  const m = path_test_map(['....', '.#..', '....', '....'])
  const out: Vec2[] = []
  // Cutting the pillar's corner would be one step; going round takes two.
  expect(find_path(m, path_test_mid(1, 0), path_test_mid(2, 1), MAP_TEST_OPEN, out)).toBe(true)
  path_test_check(m, path_test_mid(1, 0), out, MAP_TEST_OPEN)
  expect(out.length).toBe(2)
  // Open corners are crossed diagonally.
  expect(find_path(m, path_test_mid(2, 2), path_test_mid(3, 3), MAP_TEST_OPEN, out)).toBe(true)
  expect(out.length).toBe(1)
  // Two walls touching at a corner do not let anything through.
  const pinched = path_test_map(['.#', '#.'])
  expect(find_path(pinched, path_test_mid(0, 0), path_test_mid(1, 1), MAP_TEST_OPEN, out)).toBe(false)
})

test('a closed gate stops a path', () => {
  const m = path_test_map(['.G.'])
  const out: Vec2[] = []
  expect(find_path(m, path_test_mid(0, 0), path_test_mid(2, 0), MAP_TEST_SHUT, out)).toBe(false)
  expect(find_path(m, path_test_mid(0, 0), path_test_mid(2, 0), MAP_TEST_OPEN, out)).toBe(true)
  expect(out.length).toBe(2)
})

test('start == goal gives the one cell centre', () => {
  const m = path_test_walled()
  const out: Vec2[] = []
  expect(find_path(m, at(0.6, 0.6), at(0.9, 0.9), MAP_TEST_OPEN, out)).toBe(true)
  expect(out).toEqual([{ x: 0.75, z: 0.75 }])
})

test('nearest_open snaps only blocked targets', () => {
  const m = path_test_walled()
  // Already open: unchanged.
  const p = at(0.6, 0.9)
  expect(nearest_open(m, p, MAP_TEST_OPEN)).toEqual(p)
  // A wall cell goes to the floor beside it.
  expect(nearest_open(m, path_test_mid(0, 1), MAP_TEST_OPEN)).toEqual(path_test_mid(1, 1))
  for (const b of [at(NaN, NaN), at(1.0e30, -1.0e30), at(Infinity, 1)]) {
    expect(blocked(m, cell_of(m, nearest_open(m, b, MAP_TEST_OPEN)), MAP_TEST_OPEN)).toBe(false)
  }
  // Off the grid to the east snaps to the eastern edge.
  expect(cell_of(m, nearest_open(m, at(1.0e30, 1.75), MAP_TEST_OPEN)).c).toBe(6)
})

test('random paths in the largest maze finish under the expansion cap', () => {
  const m = generate_maze(1n, 13)
  const far = maze_cells_from(m, maze_room_cells(m, item(m.rooms, 0)), MAP_TEST_OPEN)
  const open: Vec2[] = []
  for (const [i, steps] of far.entries()) if (steps >= 0) open.push(path_centre(m, path_cell_at(m, i)))
  // Even a search of every open cell stays under it.
  expect(open.length).toBeLessThan(PATH_MAX_EXPANSIONS)
  let seed = 1n
  const next = (n: number): number => {
    seed = (seed * 1103515245n + 12345n) % 2147483648n
    return Number((seed / 65536n) % BigInt(n))
  }
  for (let i = 0; i < 200; i++) {
    const from = item(open, next(open.length))
    const to = item(open, next(open.length))
    check(path_search(m, from, to, MAP_TEST_OPEN, []).found)
  }
})
