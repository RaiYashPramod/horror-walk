// Whole rounds in generated mazes, played through the same bytes a client sends. The world has no clock of its own, so a
// round of eight minutes runs as fast as it can be computed.
import { expect, test } from 'vitest'
import { circle_blocked, dist } from '../src/map.ts'
import { RADIUS } from '../src/move.ts'
import { at, f } from '../src/num.ts'
import { RESULTS_TICKS, type Outcome } from '../src/round.ts'
import { world_player_on } from '../src/session.ts'
import { World, type Outbound } from '../src/world.ts'
import { bot_goal, bot_input, bots_new } from './bots.ts'
import { MAP_TEST_OPEN, check } from './helpers.ts'
import { lifecycle_test_sizes, world_test_decode, world_test_join, world_test_send } from './world_helpers.ts'

const LONG = { timeout: 1_800_000 }

/** The countdown and a whole round. */
const SIM_TEST_LONGEST = 14550

interface SimTestRun {
  /** Every Results message sent to the first player. */
  results: Uint8Array
  /** The tick on which the round was over. */
  over_at: number
  outcomes: Outcome[]
  thrown: number
}

/** `players` players joined and the countdown started, in the maze that the server makes for them. */
function sim_test_world(seed: bigint, players: number): World {
  const w = World.new(seed, 0n)
  for (let i = 0; i < players; i++) world_test_join(w, i + 1, i + 1)
  world_test_send(w, 1, [4])
  expect(w.round.phase).toBe('Countdown')
  return w
}

const sim_test_over = (w: World): boolean => w.round.phase === 'Results' || w.tick >= SIM_TEST_LONGEST

/**
 * Plays bots that go for the breakers and then the exit until the round is over, checking after every tick that nobody
 * is in a wall.
 */
function sim_test_play(seed: bigint, players: number): SimTestRun {
  const w = sim_test_world(seed, players)
  const bots = bots_new(players)
  const out: Outbound[] = []
  while (!sim_test_over(w)) {
    for (const b of bots) {
      const p = world_player_on(w, b.conn)
      if (p === null || at(w.players, p).outcome !== 'Inside') continue
      world_test_send(w, b.conn, bot_input(w, b, p, bot_goal(w, p), true))
    }
    out.length = 0
    w.step(out)
    for (const p of w.players) check(!circle_blocked(w.map, p.st.pos, RADIUS, MAP_TEST_OPEN), `in a wall at ${w.tick}`)
  }
  expect(w.round.phase).toBe('Results')
  let results = new Uint8Array()
  for (const o of out) {
    if (o.conn === 1 && o.bytes.len() > 0 && world_test_decode(o.bytes.view_of()).kind === 'Results') {
      results = Uint8Array.from(o.bytes.view_of())
    }
  }
  return { results, over_at: w.tick, outcomes: w.players.map((p) => p.outcome), thrown: w.round.thrown }
}

test('bots throw the breakers and escape from an 11-block maze', LONG, () => {
  let escaped = 0
  for (let seed = 0n; seed < 6n; seed++) {
    const run = sim_test_play(seed, 3)
    for (const o of run.outcomes) expect(['Escaped', 'Caught']).toContain(o)
    const out = run.outcomes.filter((o) => o === 'Escaped').length
    // Nobody gets out without power.
    expect(out === 0 || run.thrown === 7).toBe(true)
    escaped += out
  }
  expect(escaped).toBeGreaterThanOrEqual(6)
})

test('idle players are all caught or timed out', LONG, () => {
  for (const players of [1, 4]) {
    const w = sim_test_world(7n, players)
    const out: Outbound[] = []
    while (!sim_test_over(w)) {
      out.length = 0
      w.step(out)
    }
    expect(w.round.phase).toBe('Results')
    for (const p of w.players) expect(p.outcome).toBe('Caught')
  }
})

test('same seed gives the same results', LONG, () => {
  const a = sim_test_play(11n, 3)
  const b = sim_test_play(11n, 3)
  expect(a.results.length).toBeGreaterThan(0)
  expect(a.results).toEqual(b.results)
  expect(a.over_at).toBe(b.over_at)
})

/** What ticks cost, in milliseconds. */
class SimTestCost {
  spent = 0
  worst = 0
  ticks = 0

  time<T>(what: () => T): T {
    const before = performance.now()
    const got = what()
    const took = performance.now() - before
    this.spent += took
    this.worst = Math.max(this.worst, took)
    this.ticks += 1
    return got
  }

  mean(): number {
    return this.spent / this.ticks
  }

  report(what: string): void {
    console.error(`${what}: ${this.ticks} ticks, mean ${(this.mean() * 1000).toFixed(1)} us, `
      + `worst ${(this.worst * 1000).toFixed(0)} us`)
  }
}

// What is asserted has to hold on a busy machine, where a single tick may take any time at all.
test('ticks cost little: a whole round for four, and the ones that make a maze', LONG, () => {
  // Four players run about a 13-block maze for all eight minutes. Whoever is caught is put back.
  const w = sim_test_world(7n, 4)
  expect(w.map.w).toBe(104)
  const bots = bots_new(4)
  const out: Outbound[] = []
  const round = new SimTestCost()
  let hunted = 0
  while (!sim_test_over(w)) {
    for (const b of bots) {
      const i = world_player_on(w, b.conn)
      if (i === null) continue
      const p = at(w.players, i)
      if (p.outcome === 'Caught') {
        p.outcome = 'Inside'
        p.grabs = 0
        p.st.pos = at(w.map.spawns, i)
      }
      if (p.outcome !== 'Inside') continue
      const goal = at(w.map.wander, b.leg % w.map.wander.length)
      if (dist(p.st.pos, goal) < f(0.8)) b.leg += 5
      world_test_send(w, b.conn, bot_input(w, b, i, goal, true))
    }
    out.length = 0
    round.time(() => w.step(out))
    if (w.ent?.state === 'Hunt') hunted += 1
  }
  round.report(`round for four, 13 blocks (${hunted} hunting)`)
  expect(w.round.phase).toBe('Results')
  expect(hunted).toBeGreaterThan(0)

  // The step from the results to a lobby: a new maze of 13 blocks, encoded and queued for four.
  const lobby = new SimTestCost()
  for (let i = 0; i < 60; i++) {
    w.round.phase = 'Results'
    w.round.phase_ticks = RESULTS_TICKS - 1
    out.length = 0
    lobby.time(() => w.step(out))
    expect(w.round.phase).toBe('Lobby')
    expect(w.map.w).toBe(104)
    expect(lifecycle_test_sizes(out, 4)).toEqual([104])
  }
  lobby.report('new maze of 13 blocks for four')

  // A lone player's start: 9 blocks, the size that takes the most tries.
  const start = new SimTestCost()
  for (let seed = 0n; seed < 60n; seed++) {
    const lone = World.new(seed, 0n)
    world_test_join(lone, 1, 1)
    const sent = start.time(() => world_test_send(lone, 1, [4]))
    expect(lifecycle_test_sizes(sent, 1)).toEqual([72])
  }
  start.report('start with a new maze of 9 blocks')

  for (const c of [round, lobby, start]) expect(c.mean()).toBeLessThan(500)
})
