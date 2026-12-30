import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import {
  BREAKER, EXIT, ITEM, PLAYER, ROOM_BREAKER, ROOM_LOBBY, ROOM_PLAIN, WALL, blocked, cell_of, dist, is_exit, parse_map,
  type Vec2,
} from '../src/map.ts'
import {
  MAZE_MAX_WANDER, generate_maze, maze_ascii, maze_from_seed, maze_json, maze_pick, maze_rand,
} from '../src/maze.ts'
import {
  MAZE_DOORS_OPEN, MAZE_EXIT_SHUT, maze_cells_from, maze_count, maze_fault, maze_valid,
} from '../src/maze_check.ts'
import { Trap, at } from '../src/num.ts'
import { PATH_MAX_EXPANSIONS, find_path, path_centre, path_index, path_search } from '../src/path.ts'
import { entity_test_at, entity_test_step } from './entity_helpers.ts'
import { MAP_TEST_OPEN, check, fresh, hold, maze_test_fill, pad, shared } from './helpers.ts'

const MAZE_TEST_SEEDS = 300n
const U64_MAX = 0xffffffffffffffffn

/** What 300 seeds came to. */
interface MazeTestTally {
  distinct: number
  /** How many mazes took 1, 2, 3 .. plans; the last entry counts all longer ones. */
  draws: number[]
  most_draws: number
  fewest_items: number
  fewest_spawns: number
  most_wander: number
}

function maze_test_seeds(blocks: number): MazeTestTally {
  const seen = new Set<string>()
  const t: MazeTestTally = {
    distinct: 0, draws: new Array<number>(8).fill(0), most_draws: 0, fewest_items: 999, fewest_spawns: 999, most_wander: 0,
  }
  for (let seed = 1n; seed <= MAZE_TEST_SEEDS; seed++) {
    const draws = { v: 0 }
    const m = maze_from_seed(seed, blocks, draws)
    // No seed has to fall back on the next one.
    if (m === null) throw new Error(`nothing from seed ${seed}`)
    expect(maze_fault(m)).toBeNull()
    expect(m.seed).toBe(seed)
    expect([m.w, m.h, m.cell]).toEqual([blocks * 8, blocks * 8, 0.5])
    expect(m.kinds.length).toBe(m.w * m.h)
    expect([maze_count(m, PLAYER), m.spawns.length]).toEqual([4, 4])
    expect([maze_count(m, BREAKER), m.breakers.length]).toEqual([3, 3])
    expect([maze_count(m, EXIT), m.exit_cells.length]).toEqual([4, 4])
    expect(m.rooms.length === 5 || (m.rooms.length === 6 && blocks > 9)).toBe(true)
    for (const [i, room] of m.rooms.entries()) {
      expect(room.id).toBe(i)
      expect(room.kind).toBe(i === 0 ? ROOM_LOBBY : i < 4 ? ROOM_BREAKER : ROOM_PLAIN)
    }
    const items = maze_count(m, ITEM)
    expect(m.wander.length).toBe(items + 3 + m.rooms.length)
    expect(m.wander.length).toBeLessThanOrEqual(MAZE_MAX_WANDER)
    for (const p of m.wander) check(!blocked(m, cell_of(m, p), MAZE_EXIT_SHUT))
    t.most_wander = Math.max(t.most_wander, m.wander.length)
    t.draws[Math.min(draws.v, 8) - 1]! += 1
    t.most_draws = Math.max(t.most_draws, draws.v)
    t.fewest_items = Math.min(t.fewest_items, items)
    t.fewest_spawns = Math.min(t.fewest_spawns, m.entity_spawns.length)
    seen.add(maze_ascii(m))
  }
  t.distinct = seen.size
  return t
}

test.each([9, 11, 13])('maze: seeds 1 to 300 are valid at %i blocks, and differ', { timeout: 180_000 }, (blocks) => {
  const t = maze_test_seeds(blocks)
  console.error(`maze ${blocks}: ${t.distinct} distinct, plans drawn 1..7, 8+: ${t.draws}, most ${t.most_draws}; `
    + `at least ${t.fewest_items} items, ${t.fewest_spawns} ghost spawns, at most ${t.most_wander} places to wander to`)
  expect(t.distinct).toBeGreaterThanOrEqual(295)
})

test('maze: the same seed gives the same maze, extreme seeds included', () => {
  for (const seed of [0n, 1n, 77n, U64_MAX]) {
    for (const blocks of [9, 11, 13]) {
      const a = generate_maze(seed, blocks)
      const b = generate_maze(seed, blocks)
      expect(maze_json(a)).toBe(maze_json(b))
      expect(a.wander).toEqual(b.wander)
      expect(a.id).toBe(b.id)
      expect(a.seed).toBe(seed)
      expect(maze_valid(a)).toBe(true)
    }
  }
})

// Checked without the block graph that the generator and `maze_fault` use: by filling a block with wall and walking the
// cells that are left.
test('maze: no one corridor block cuts the lobby off from the exit', () => {
  for (const blocks of [9, 11, 13]) {
    for (let seed = 1n; seed <= 10n; seed++) {
      const m = generate_maze(seed, blocks)
      const start = path_index(m, cell_of(m, at(m.spawns, 0)))
      const e = at(m.exit_cells, 0)
      const lobby = at(m.rooms, 0)
      const block = (cell: number): number => Math.floor(cell / 8)
      for (let br = 1; br < blocks - 1; br++) {
        for (let bc = 1; bc < blocks - 1; bc++) {
          if (br === block(e.r) && bc === block(e.c)) continue
          if (bc >= block(lobby.c) && bc <= block(lobby.c) + 1 && br >= block(lobby.r) && br <= block(lobby.r) + 1) continue
          const filled = maze_test_fill(m, { c: bc * 8, r: br * 8 }, 8, 8, WALL)
          const reach = maze_cells_from(filled, [start], MAP_TEST_OPEN)
          for (const x of m.exit_cells) check(at(reach, path_index(m, x)) > 0, `seed ${seed}: block ${bc}, ${br}`)
        }
      }
    }
  }
})

/**
 * The most cells any search from a ghost spawn to a breaker, the exit or a place to wander to expands, over all the seeds.
 */
function maze_test_ghost_paths(blocks: number): number {
  const out: Vec2[] = []
  let worst = 0
  for (let seed = 1n; seed <= MAZE_TEST_SEEDS; seed++) {
    const m = generate_maze(seed, blocks)
    for (const from of m.entity_spawns) {
      // The breakers are among the places to wander to.
      for (const to of m.wander) {
        const s = path_search(m, from, to, MAZE_EXIT_SHUT, out)
        check(s.found)
        worst = Math.max(worst, s.expansions)
      }
      for (const e of m.exit_cells) {
        const s = path_search(m, from, path_centre(m, e), MAZE_DOORS_OPEN, out)
        check(s.found)
        worst = Math.max(worst, s.expansions)
      }
    }
  }
  return worst
}

test.each([9, 11, 13])('maze: the ghost finds its way about seeds 1 to 300 at %i blocks', { timeout: 1_800_000 }, (blocks) => {
  const worst = maze_test_ghost_paths(blocks)
  console.error(`maze ${blocks}: at most ${worst} expansions of ${PATH_MAX_EXPANSIONS}`)
  expect(worst).toBeLessThan(PATH_MAX_EXPANSIONS)
})

test('maze: a player walks into the exit when it is open and stops at it when shut', () => {
  for (let seed = 1n; seed <= 20n; seed++) {
    const m = generate_maze(seed, 9)
    const e = path_centre(m, at(m.exit_cells, 1))
    expect(find_path(m, at(m.spawns, 0), e, MAP_TEST_OPEN, [])).toBe(true)
    // From the middle of the corridor, straight at the door.
    const first = at(m.exit_cells, 0)
    const across = first.c === at(m.exit_cells, 3).c
    const inward = (across ? first.c : first.r) < 36 ? 1 : -1
    const from = across ? fresh(e.x + inward, e.z) : fresh(e.x, e.z + inward)
    const push = inward > 0 ? -127 : 127
    const inp = across ? pad(push, 0, 0) : pad(0, push, 0)
    const open = hold(from, inp, m, MAP_TEST_OPEN, 60)
    expect(is_exit(m, cell_of(m, open.pos))).toBe(true)
    const shut = hold(from, inp, m, { gate: true, exit: false }, 60)
    expect(is_exit(m, cell_of(m, shut.pos))).toBe(false)
  }
})

// The game waits while a maze is made. The bound leaves room for a busy machine.
test('maze: making a maze is quick', () => {
  for (const blocks of [9, 11, 13]) {
    let spent = 0
    let worst = 0
    for (let seed = 1n; seed <= 60n; seed++) {
      const before = performance.now()
      const m = generate_maze(seed, blocks)
      const took = performance.now() - before
      expect(m.w).toBe(blocks * 8)
      spent += took
      worst = Math.max(worst, took)
    }
    console.error(`maze ${blocks}: mean ${(spent / 60).toFixed(1)} ms, worst ${worst.toFixed(1)} ms`)
    expect(spent / 60).toBeLessThan(200)
  }
})

test("maze: the ghost's wandering takes it into every room, the lobby too", () => {
  const m = generate_maze(1n, 9)
  const e = entity_test_at(m, at(m.entity_spawns, 0), 'Wander')
  const entered = m.rooms.map(() => false)
  for (let t = 0; t < 30000; t++) {
    entity_test_step(e, m, [], [], 200)
    const c = cell_of(m, e.pos)
    for (const [i, room] of m.rooms.entries()) {
      if (c.c >= room.c && c.r >= room.r && c.c < room.c + room.w && c.r < room.r + room.h) entered[i] = true
    }
  }
  expect(entered).toEqual(m.rooms.map(() => true))
})

test('maze: the map file reads back as the same maze', () => {
  const m = generate_maze(5n, 11)
  const back = parse_map(maze_json(m))
  expect(maze_valid(back)).toBe(true)
  expect(back.kinds).toEqual(m.kinds)
  expect(back.id).toBe(m.id)
  expect(back.seed).toBe(5n)
  expect(back.cell).toBe(m.cell)
  expect(back.rooms).toEqual(m.rooms)
  expect([back.breakers.length, back.exit_cells.length]).toEqual([3, 4])
  expect(m.wander.length).toBeGreaterThan(0)
  expect(back.wander.length).toBe(m.wander.length)
  for (const [i, p] of m.wander.entries()) expect(dist(at(back.wander, i), p)).toBe(0)
})

test('maze: the committed samples are what seed 1 gives', () => {
  for (const blocks of [9, 11, 13]) {
    // Seed 1 at each size, as printed by the original server.
    const text = shared(`map/maze-${blocks}.json`)
    const m = generate_maze(1n, blocks)
    const sample = parse_map(text)
    expect(m.kinds).toEqual(sample.kinds)
    expect(m).toEqual(sample)
    expect(maze_json(m)).toBe(text)
  }
})

describe('other seeds', () => {
  // The first 16 digits of the SHA-256 of the original server's mazes as JSON, by blocks and seed.
  const digests = JSON.parse(readFileSync(new URL('maze-digests.json', import.meta.url), 'utf8')) as
    Record<string, Record<string, string>>

  test.each(Object.entries(digests))('at %s blocks other seeds give the recorded mazes too', (blocks, seeds) => {
    const got = Object.keys(seeds).map((seed) => {
      const text = maze_json(generate_maze(BigInt(seed), Number(blocks)))
      return [seed, createHash('sha256').update(text).digest('hex').slice(0, 16)]
    })
    expect(got.length).toBe(47)
    expect(Object.fromEntries(got)).toEqual(seeds)
  })

  test('maze_rand is splitmix64', () => {
    // The published values for seed 1234567.
    const rng = { v: 1234567n }
    expect([maze_rand(rng), maze_rand(rng), maze_rand(rng)])
      .toEqual([6457827717110365317n, 3203168211198807973n, 9817491932198370423n])
  })

  test('a size or seed that makes no sense throws', () => {
    expect(() => generate_maze(1n, 10)).toThrow(Trap)
    expect(() => generate_maze(-1n, 9)).toThrow(Trap)
    expect(() => generate_maze(U64_MAX + 1n, 9)).toThrow(Trap)
    expect(() => maze_pick({ v: 1n }, 0)).toThrow(Trap)
  })
})
