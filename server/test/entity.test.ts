import { expect, test } from 'vitest'
import {
  ENTITY_CHARGE_TICKS, entity_confirm_grab, entity_hold, entity_reject_grab, entity_spawn, entity_step, entity_stun,
  entity_wire, type EntState, type Entity, type Seen,
} from '../src/entity.ts'
import { blocked, cell_of, dist, line_clear, type MallMap, type Vec2 } from '../src/map.ts'
import { generate_maze } from '../src/maze.ts'
import { maze_cells_from, maze_room_cells } from '../src/maze_check.ts'
import { at as nth } from '../src/num.ts'
import { path_index } from '../src/path.ts'
import type { Noise } from '../src/senses.ts'
import { entity_test_at, entity_test_step } from './entity_helpers.ts'
import { MAP_TEST_OPEN, MAP_TEST_SHUT, at as spot, check, fresh } from './helpers.ts'
import { world_test_map, world_test_mid as entity_test_mid, type Mark } from './world_helpers.ts'

/** An open floor of `w` x `h` 0.5 m cells, `marks` painted on it. */
const entity_test_map = (w: number, h: number, marks: readonly Mark[]): MallMap => world_test_map(w, h, marks, 1)

/** 20 m x 30 m of floor with entity spawns near two corners. */
const entity_test_hall = (): MallMap => entity_test_map(40, 60, [[2, 2, 'M'], [37, 57, 'M']])

const entity_test_seen = (id: number, pos: Vec2): Seen => ({ id, st: fresh(pos.x, pos.z) })

function entity_test_run(e: Entity, m: MallMap, ticks: number): void {
  for (let i = 0; i < ticks; i++) entity_test_step(e, m, [], [], 200)
}

test("entity states have the protocol's wire bytes", () => {
  const states: EntState[] = ['Dormant', 'Wander', 'Investigate', 'Hunt', 'Search', 'Feeding']
  expect(states.map((state) => entity_wire({ state, charge: 1 }))).toEqual([0, 1, 2, 3, 4, 5])
  // Hunting, it charges or is out of breath.
  expect(entity_wire({ state: 'Hunt', charge: 0 })).toBe(6)
  expect([entity_wire({ state: 'Holding', charge: 0 }), entity_wire({ state: 'Stunned', charge: 0 })]).toEqual([7, 8])
})

test('stays dormant for 1799 quiet ticks and wanders at 1800', () => {
  const m = entity_test_hall()
  const e = entity_spawn(m, [], 1n, MAP_TEST_OPEN)
  const start = e.pos
  for (let t = 1; t < 1800; t++) {
    entity_test_step(e, m, [], [], t)
    expect(e.state).toBe('Dormant')
  }
  expect(e.pos).toEqual(start)
  entity_test_step(e, m, [], [], 1800)
  expect(e.state).toBe('Wander')
})

test('a sprint noise wakes it, a walk noise does not', () => {
  const m = entity_test_hall()
  const at = entity_test_mid(20, 10)
  const e = entity_test_at(m, at, 'Dormant')
  const walk: Noise = { pos: spot(at.x, at.z + 5), radius: 6 }
  entity_test_step(e, m, [], [walk], 200)
  expect(e.state).toBe('Dormant')
  const sprint: Noise = { pos: spot(at.x, at.z + 10), radius: 14 }
  entity_test_step(e, m, [], [sprint], 201)
  expect(e.state).toBe('Investigate')
  expect(e.target).toEqual(sprint.pos)
})

test('a dormant entity does not see', () => {
  const m = entity_test_hall()
  const at = entity_test_mid(20, 10)
  const e = entity_test_at(m, at, 'Dormant')
  entity_test_step(e, m, [entity_test_seen(1, spot(at.x, at.z + 3))], [], 200)
  expect(e.state).toBe('Dormant')
})

test('investigates the loudest noise, then the nearest; on the way only one as loud retargets', () => {
  const m = entity_test_hall()
  const at = entity_test_mid(20, 10)
  const soft: Noise = { pos: entity_test_mid(20, 14), radius: 6 }
  const loud: Noise = { pos: entity_test_mid(20, 30), radius: 14 }
  const e = entity_test_at(m, at, 'Wander')
  entity_test_step(e, m, [], [soft, loud], 200)
  expect(e.state).toBe('Investigate')
  expect(e.target.z).toBe(loud.pos.z)

  const near: Noise = { pos: entity_test_mid(20, 18), radius: 14 }
  const tie = entity_test_at(m, at, 'Wander')
  entity_test_step(tie, m, [], [loud, near], 200)
  expect(tie.target.z).toBe(near.pos.z)

  const grows = entity_test_at(m, at, 'Wander')
  entity_test_step(grows, m, [], [soft], 200)
  expect(grows.target.z).toBe(soft.pos.z)
  entity_test_step(grows, m, [], [{ pos: near.pos, radius: 2 }], 201)
  expect(grows.target.z).toBe(soft.pos.z)
  entity_test_step(grows, m, [], [{ pos: near.pos, radius: 6 }], 202)
  expect(grows.target.z).toBe(near.pos.z)
  entity_test_step(grows, m, [], [loud], 203)
  expect(grows.target.z).toBe(loud.pos.z)
  entity_test_step(grows, m, [], [soft], 204)
  expect(grows.target.z).toBe(loud.pos.z)
})

test('a player who keeps sprinting keeps drawing it, at one path search in six ticks', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 4), 'Wander')
  for (let t = 0; t < 60; t++) {
    // Behind it, so never seen: the noise moves half a metre every few ticks.
    const at = entity_test_mid(2 + Math.trunc(t / 2), 2)
    entity_test_step(e, m, [], [{ pos: at, radius: 14 }], 200)
    expect(e.state).toBe('Investigate')
    expect(e.target.x).toBe(at.x)
  }
  expect(e.searches).toBe(10)
})

test('once it has arrived and is waiting, any noise retargets', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  entity_test_step(e, m, [], [{ pos: entity_test_mid(20, 14), radius: 14 }], 200)
  entity_test_run(e, m, 50)
  expect(e.state).toBe('Investigate')
  expect(e.wait_ticks).toBeGreaterThan(0)
  const faint: Noise = { pos: entity_test_mid(16, 14), radius: 2 }
  entity_test_step(e, m, [], [faint], 200)
  expect(e.target.x).toBe(faint.pos.x)
  expect(e.wait_ticks).toBe(0)
})

test('reaches the noise, waits 90 ticks and wanders', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  const noise: Noise = { pos: entity_test_mid(20, 18), radius: 6 }
  entity_test_step(e, m, [], [noise], 200)
  // 4 m at 2.4 m/s is 50 ticks.
  let ticks = 1
  while (dist(e.pos, noise.pos) > 0.001) {
    entity_test_step(e, m, [], [], 200)
    ticks += 1
    expect(ticks).toBeLessThanOrEqual(51)
  }
  expect(ticks).toBeGreaterThanOrEqual(50)
  entity_test_run(e, m, 89)
  expect(e.state).toBe('Investigate')
  expect(dist(e.pos, noise.pos)).toBeLessThanOrEqual(0.001)
  entity_test_run(e, m, 1)
  expect(e.state).toBe('Wander')
})

test('seeing a player starts a hunt within one tick, for the nearest one', () => {
  const m = entity_test_hall()
  const at = entity_test_mid(20, 10)
  const players = [entity_test_seen(4, entity_test_mid(20, 30)), entity_test_seen(9, entity_test_mid(20, 24))]
  const states: EntState[] = ['Wander', 'Investigate', 'Search']
  for (const s of states) {
    const e = entity_test_at(m, at, s)
    entity_test_step(e, m, players, [], 200)
    expect(e.state).toBe('Hunt')
    expect(e.prey).toBe(9)
  }
})

/** Metres it goes in each tick with a player in sight, straight ahead and out of reach, from the one that sees them on. */
function entity_test_paces(stage: number, ticks: number): number[] {
  const m = entity_test_map(8, 200, [])
  const e = entity_test_at(m, entity_test_mid(4, 4), 'Wander')
  return Array.from({ length: ticks }, () => {
    const from = e.pos
    entity_step(e, m, [entity_test_seen(1, spot(from.x, from.z + 8))], [], 200, stage, MAP_TEST_OPEN)
    expect(e.yaw).toBe(0)
    return dist(from, e.pos) * 30
  })
}

/** The lengths of the runs of one speed in `paces`, with that speed. */
function entity_test_spells(paces: readonly number[]): [metres_per_s: number, ticks: number][] {
  const spells: [number, number][] = []
  for (const pace of paces) {
    const v = Math.round(pace * 10) / 10
    const last = spells.at(-1)
    if (last?.[0] === v) last[1] += 1
    else spells.push([v, 1])
  }
  return spells
}

test('it charges at 4.6 m/s for 120 ticks and then goes at 2 m/s for 150, 120 or 90 by stage, over and over', () => {
  for (const [stage, rest] of [[0, 150], [1, 120], [2, 90], [255, 90]] as const) {
    expect(entity_test_spells(entity_test_paces(stage, 2 * (120 + rest)))).toEqual([[4.6, 120], [2, rest], [4.6, 120], [2, rest]])
  }
})

test('with its breath back it charges only at somebody it sees', () => {
  const m = entity_test_map(40, 60, [])
  const e = entity_test_at(m, entity_test_mid(20, 4), 'Hunt')
  e.winded = 3
  e.lost_ticks = 1
  e.last_seen = entity_test_mid(20, 50)
  for (let i = 0; i < 20; i++) {
    entity_test_step(e, m, [], [], 200)
    expect([e.state, e.charge]).toEqual(['Hunt', 0])
  }
  entity_test_step(e, m, [entity_test_seen(1, entity_test_mid(20, 40))], [], 200)
  expect(e.charge).toBe(ENTITY_CHARGE_TICKS)
})

test('losing its prey does not give it its breath back: seen again too soon, it follows slowly', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 4), 'Wander')
  const { id, st } = entity_test_seen(1, entity_test_mid(20, 57))
  const prey = [{ id, st: { ...st, flashlight: true } }]
  for (let i = 0; i <= ENTITY_CHARGE_TICKS; i++) entity_test_step(e, m, prey, [], 200)
  expect([e.charge, e.winded]).toEqual([0, 150])
  entity_test_run(e, m, 60)
  expect(e.state).toBe('Search')
  const seen = [entity_test_seen(1, spot(e.pos.x + 1.4, e.pos.z))]
  for (let i = 0; i < 89; i++) {
    seen[0] = entity_test_seen(1, spot(e.pos.x + 1.4, e.pos.z))
    entity_test_step(e, m, seen, [], 200)
    expect([e.state, e.charge]).toEqual(['Hunt', 0])
  }
  entity_test_step(e, m, seen, [], 200)
  expect(e.charge).toBe(ENTITY_CHARGE_TICKS)
})

test('a charge cut short leaves it as winded as a whole one: seen for 20 ticks, hidden for 60, seen again', () => {
  for (const [stage, rest] of [[0, 150], [1, 120], [2, 90]] as const) {
    const m = entity_test_hall()
    const e = entity_test_at(m, entity_test_mid(20, 4), 'Wander')
    const step = (players: Seen[]): void => void entity_step(e, m, players, [], 200, stage, MAP_TEST_OPEN)
    for (let i = 0; i < 20; i++) step([entity_test_seen(1, entity_test_mid(20, 36))])
    expect(e.charge).toBeGreaterThan(0)
    for (let i = 0; i < 60; i++) step([])
    expect([e.state, e.charge, e.winded]).toEqual(['Search', 0, rest])
    const beside = (): Seen[] => [entity_test_seen(1, spot(e.pos.x, e.pos.z - 1.4))]
    for (let i = 1; i < rest; i++) {
      const from = e.pos
      step(beside())
      expect([e.state, entity_wire(e)]).toEqual(['Hunt', 6])
      expect(dist(from, e.pos)).toBeLessThanOrEqual(2 / 30 + 0.001)
    }
    step(beside())
    expect(entity_wire(e)).toBe(3)
  }
})

test('it gets its breath back while it holds somebody or is stunned, but a grab in a charge costs it that', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Hunt')
  e.charge = 50
  entity_hold(e, 1, entity_test_mid(20, 11))
  expect(e.winded).toBe(150)
  entity_test_run(e, m, 40)
  entity_stun(e)
  entity_test_run(e, m, 60)
  expect([e.state, e.winded]).toEqual(['Stunned', 50])
})

test('holding somebody it does nothing else; stunned it stands for 120 ticks, and then searches where it is', () => {
  const m = entity_test_hall()
  const pos = entity_test_mid(20, 10)
  const e = entity_test_at(m, pos, 'Hunt')
  const others = [entity_test_seen(3, entity_test_mid(20, 11)), entity_test_seen(4, entity_test_mid(21, 11))]
  const noise: Noise = { pos: entity_test_mid(20, 30), radius: 30 }
  entity_hold(e, 3, entity_test_mid(20, 8))
  expect(e.yaw).toBe(32768)
  for (let i = 0; i < 300; i++) expect(entity_test_step(e, m, others, [noise], 200)).toBeNull()
  expect([e.state, e.prey, e.pos]).toEqual(['Holding', 3, pos])
  entity_stun(e)
  for (let i = 0; i < 119; i++) {
    expect(entity_test_step(e, m, others, [noise], 200)).toBeNull()
    expect([e.state, e.pos]).toEqual(['Stunned', pos])
  }
  entity_test_step(e, m, [], [], 200)
  expect([e.state, e.pos, e.last_seen]).toEqual(['Search', pos, pos])
  for (let i = 0; i < 200; i++) {
    entity_test_run(e, m, 1)
    expect(dist(e.target, pos)).toBeLessThanOrEqual(6 + 0.36)
  }
})

test('prey out of sight for 60 ticks starts a search where it was last seen', () => {
  const m = entity_test_map(40, 60, Array.from({ length: 30 }, (_, c) => [c, 30, '#'] as const))
  const e = entity_test_at(m, entity_test_mid(20, 4), 'Wander')
  const last = entity_test_mid(20, 20)
  entity_test_step(e, m, [entity_test_seen(1, last)], [], 200)
  expect(e.state).toBe('Hunt')
  const hidden = [entity_test_seen(1, entity_test_mid(20, 40))]
  for (let i = 0; i < 59; i++) {
    entity_test_step(e, m, hidden, [], 200)
    expect(e.state).toBe('Hunt')
    // It makes for where the prey was, not where it is.
    expect(e.target).toEqual(last)
  }
  entity_test_step(e, m, hidden, [], 200)
  expect(e.state).toBe('Search')
  expect(e.prey).toBeNull()
  expect(e.target).toEqual(last)
})

test('a search visits points within 6 m and ends at 240 ticks', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 20), 'Wander')
  const last = entity_test_mid(20, 24)
  entity_test_step(e, m, [entity_test_seen(1, last)], [], 200)
  entity_test_run(e, m, 60)
  expect(e.state).toBe('Search')
  let elsewhere = 0
  for (let i = 0; i < 239; i++) {
    entity_test_run(e, m, 1)
    expect(e.state).toBe('Search')
    // A cell centre may sit a little outside the circle its point was drawn in.
    expect(dist(e.target, last)).toBeLessThanOrEqual(6 + 0.36)
    if (dist(e.target, last) > 0.5) elsewhere += 1
  }
  expect(elsewhere).toBeGreaterThan(0)
  entity_test_run(e, m, 1)
  expect(e.state).toBe('Wander')
})

test('hearing or seeing a player interrupts a search', () => {
  const m = entity_test_hall()
  const at = entity_test_mid(20, 20)
  const heard = entity_test_at(m, at, 'Search')
  entity_test_step(heard, m, [], [{ pos: entity_test_mid(20, 14), radius: 6 }], 200)
  expect(heard.state).toBe('Investigate')
  const saw = entity_test_at(m, at, 'Search')
  entity_test_step(saw, m, [entity_test_seen(1, entity_test_mid(20, 30))], [], 200)
  expect(saw.state).toBe('Hunt')
})

test('a crouched player in cover at 3 m is not hunted', () => {
  const m = entity_test_map(40, 60, [[20, 16, 'c']])
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  const there = entity_test_mid(20, 16)
  const hider: Seen = { id: 1, st: { ...fresh(there.x, there.z), crouched: true } }
  entity_test_step(e, m, [hider], [], 200)
  expect(e.state).toBe('Wander')
  // The same place, standing up.
  const standing = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  entity_test_step(standing, m, [entity_test_seen(1, there)], [], 200)
  expect(standing.state).toBe('Hunt')
})

test('prey within reach is grabbed on the 9th tick, not the 8th', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  const players = [entity_test_seen(3, entity_test_mid(20, 11))]
  for (let i = 0; i < 8; i++) expect(entity_test_step(e, m, players, [], 200)).toBeNull()
  expect(entity_test_step(e, m, players, [], 200)).toBe(3)
  // Unanswered, it holds the hunt and says so again.
  expect(e.state).toBe('Hunt')
  expect(entity_test_step(e, m, players, [], 200)).not.toBeNull()
  expect(e.state).toBe('Hunt')
})

test('stepping out of reach starts the count again', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  const close = [entity_test_seen(3, entity_test_mid(20, 11))]
  for (let i = 0; i < 8; i++) entity_test_step(e, m, close, [], 200)
  entity_test_step(e, m, [entity_test_seen(3, entity_test_mid(20, 30))], [], 200)
  e.pos = entity_test_mid(20, 10)
  e.need_path = true
  for (let i = 0; i < 8; i++) expect(entity_test_step(e, m, close, [], 200)).toBeNull()
  expect(entity_test_step(e, m, close, [], 200)).not.toBeNull()
})

test('no grab before tick 150', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  const players = [entity_test_seen(3, entity_test_mid(20, 11))]
  for (let t = 1; t < 150; t++) expect(entity_test_step(e, m, players, [], t)).toBeNull()
  for (let t = 150; t < 158; t++) expect(entity_test_step(e, m, players, [], t)).toBeNull()
  expect(entity_test_step(e, m, players, [], 158)).not.toBeNull()
})

test('a rejected grab needs 9 more ticks', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  const players = [entity_test_seen(3, entity_test_mid(20, 11))]
  for (let i = 0; i < 8; i++) entity_test_step(e, m, players, [], 200)
  expect(entity_test_step(e, m, players, [], 200)).not.toBeNull()
  entity_reject_grab(e)
  expect(e.state).toBe('Hunt')
  expect(e.prey).not.toBeNull()
  for (let i = 0; i < 8; i++) expect(entity_test_step(e, m, players, [], 200)).toBeNull()
  expect(entity_test_step(e, m, players, [], 200)).not.toBeNull()
})

test('feeding lasts 120 ticks and ignores players and noises', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  const players = [entity_test_seen(3, entity_test_mid(20, 11))]
  for (let i = 0; i < 9; i++) entity_test_step(e, m, players, [], 200)
  entity_confirm_grab(e)
  expect(e.state).toBe('Feeding')
  expect(e.prey).toBeNull()
  const at = e.pos
  const noise: Noise = { pos: entity_test_mid(20, 30), radius: 14 }
  for (let i = 0; i < 119; i++) {
    expect(entity_test_step(e, m, players, [noise], 200)).toBeNull()
    expect(e.state).toBe('Feeding')
    expect(e.pos).toEqual(at)
  }
  entity_test_step(e, m, players, [noise], 200)
  expect(e.state).toBe('Wander')
})

test('in a maze it starts 40 steps from the lobby and out of sight, on any such spawn', () => {
  const doors = { gate: true, exit: false }
  for (const blocks of [9, 11, 13]) {
    const m = generate_maze(3n, blocks)
    const far = maze_cells_from(m, maze_room_cells(m, nth(m.rooms, 0)), doors)
    const players = m.spawns.map((p, i) => entity_test_seen(i, p))
    const used = m.entity_spawns.map(() => false)
    for (let seed = 0n; seed < 200n; seed++) {
      const e = entity_spawn(m, players, seed, doors)
      check(e.state === 'Dormant')
      check(nth(far, path_index(m, cell_of(m, e.pos))) >= 40)
      for (const p of players) check(!line_clear(m, e.pos, p.st.pos, doors))
      for (const [i, p] of m.entity_spawns.entries()) if (dist(e.pos, p) < 0.001) used[i] = true
    }
    // Not only the farthest.
    expect(used).toEqual(m.entity_spawns.map(() => true))
  }
})

test('with every spawn near or in view, it takes the longest walk, not the longest line', () => {
  // Players at the top; a wall leaves the spawn just below them a long way round.
  const marks: Mark[] = [[2, 2, 'P'], [2, 8, 'M'], [20, 2, 'M']]
  for (let c = 0; c < 19; c++) marks.push([c, 5, '#'])
  const m = entity_test_map(21, 10, marks)
  const players = [entity_test_seen(1, entity_test_mid(2, 2))]
  for (let seed = 0n; seed < 10n; seed++) {
    const e = entity_spawn(m, players, seed, MAP_TEST_OPEN)
    expect(e.pos).toEqual(entity_test_mid(2, 8))
    // Seen by someone standing next to it, it is still the farthest.
    const watched = entity_spawn(m, [entity_test_seen(1, entity_test_mid(4, 8))], seed, MAP_TEST_OPEN)
    expect(watched.pos).toEqual(e.pos)
  }
})

test('a map with nowhere to go and nobody there does not trap', () => {
  const m = entity_test_map(4, 4, [])
  const e = entity_spawn(m, [], 0n, MAP_TEST_OPEN)
  expect(blocked(m, cell_of(m, e.pos), MAP_TEST_OPEN)).toBe(false)
  for (let t = 1800; t < 1900; t++) entity_test_step(e, m, [], [], t)
  expect(e.state).toBe('Wander')
})

/** A floor cut in two by a gate, closed to a step with the gate shut. */
function entity_test_cut(): MallMap {
  const marks: Mark[] = [[5, 45, 'X']]
  for (let c = 0; c < 40; c++) marks.push([c, 30, 'G'])
  return entity_test_map(40, 60, marks)
}

test('an unreachable noise is given up on at the first failure', () => {
  const m = entity_test_cut()
  const at = entity_test_mid(20, 26)
  const e = entity_test_at(m, at, 'Wander')
  const noise: Noise = { pos: entity_test_mid(20, 34), radius: 14 }
  entity_step(e, m, [], [noise], 200, 0, MAP_TEST_SHUT)
  expect(e.state).toBe('Wander')
  expect(e.searches).toBe(1)
  expect(e.pos).toEqual(at)
  // Heard again and again, it is tried again only now and then.
  for (let i = 0; i < 60; i++) entity_step(e, m, [], [noise], 200, 0, MAP_TEST_SHUT)
  expect(e.searches).toBeLessThanOrEqual(11)
})

test('wandering where nothing can be reached does not search every tick', () => {
  const m = entity_test_cut()
  const e = entity_test_at(m, entity_test_mid(20, 26), 'Wander')
  // The only place to wander to is across the gate.
  for (let i = 0; i < 60; i++) entity_step(e, m, [], [], 200, 0, MAP_TEST_SHUT)
  expect(e.searches).toBeGreaterThanOrEqual(9)
  expect(e.searches).toBeLessThanOrEqual(11)
})

test('a hunt looks for a new path every sixth tick, found or not', () => {
  const m = entity_test_cut()
  const at = entity_test_mid(20, 4)
  for (const doors of [MAP_TEST_OPEN, MAP_TEST_SHUT]) {
    const e = entity_test_at(m, at, 'Hunt')
    // Kept up without sight: the last sighting is across the gate.
    e.last_seen = entity_test_mid(20, 50)
    const searched: number[] = []
    for (let t = 0; t < 30; t++) {
      const before = e.searches
      entity_step(e, m, [], [], 200, 0, doors)
      if (e.searches !== before) searched.push(t)
    }
    expect(searched).toEqual([0, 6, 12, 18, 24])
  }
})

test('two players taking turns at being nearest cannot put off the grab', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  const at = e.pos
  let got: number | null = null
  for (let t = 0; t < 9; t++) {
    const near = 0.6
    const far = 0.9
    const players = [
      entity_test_seen(1, spot(at.x - 0.2, at.z + (t % 2 === 0 ? near : far))),
      entity_test_seen(2, spot(at.x + 0.2, at.z + (t % 2 === 0 ? far : near))),
    ]
    // Held still, so that both stay in reach.
    e.pos = at
    got = entity_test_step(e, m, players, [], 200)
    expect(e.prey).toBe(1)
  }
  expect(got).toBe(1)
})

test('a prey that leaves reach gives way to the nearest player', () => {
  const m = entity_test_hall()
  const e = entity_test_at(m, entity_test_mid(20, 10), 'Wander')
  const close = entity_test_seen(1, entity_test_mid(20, 11))
  const other = entity_test_seen(2, entity_test_mid(20, 14))
  entity_test_step(e, m, [close, other], [], 200)
  expect(e.prey).toBe(1)
  e.pos = entity_test_mid(20, 10)
  entity_test_step(e, m, [entity_test_seen(1, entity_test_mid(20, 30)), other], [], 200)
  expect(e.prey).toBe(2)
})

/** A walled maze-like floor, and a player who shows up and makes noise now and then. */
function entity_test_trace(seed: bigint): Vec2[] {
  const marks: Mark[] = [
    [1, 1, 'M'], [28, 28, 'M'], [28, 1, 'M'], [1, 28, 'X'], [12, 3, 'X'], [25, 15, 'X'], [8, 20, 'X'],
  ]
  for (let i = 0; i < 30; i++) if (i % 11 !== 5) marks.push([i, 10, '#'], [18, i, '#'])
  const m = entity_test_map(30, 30, marks)
  const e = entity_spawn(m, [], seed, MAP_TEST_OPEN)
  const trace: Vec2[] = []
  for (let t = 1800; t < 4800; t++) {
    const players = t % 700 < 120 ? [entity_test_seen(2, entity_test_mid(5, 20))] : []
    const noises: Noise[] = t % 900 === 450 ? [{ pos: entity_test_mid(25, 5), radius: 14 }] : []
    const prev = e.pos
    if (entity_step(e, m, players, noises, t, 2, MAP_TEST_OPEN).grabbed !== null) entity_confirm_grab(e)
    check(!blocked(m, cell_of(m, e.pos), MAP_TEST_OPEN), `in a wall at tick ${t}`)
    check(dist(prev, e.pos) <= 4.6 / 30 + 0.001, `too fast at tick ${t}`)
    trace.push(e.pos)
  }
  return trace
}

test('same seed and inputs give the same trace, never through a wall or too fast', () => {
  const a = entity_test_trace(42n)
  const b = entity_test_trace(42n)
  const c = entity_test_trace(43n)
  expect(a).toEqual(b)
  expect(a).not.toEqual(c)
})
