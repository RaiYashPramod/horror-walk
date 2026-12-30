// Throwing breakers, through the bytes a client sends: how long a hold takes, what pauses it, what ends it, and what
// comes of a throw.
import { expect, test } from 'vitest'
import { BTN_INTERACT, type GameEvent } from '../src/codec.ts'
import { entity_spawn } from '../src/entity.ts'
import { dist } from '../src/map.ts'
import type { Rng } from '../src/maze.ts'
import { RADIUS } from '../src/move.ts'
import { f } from '../src/num.ts'
import { BREAKER_HOLD, ROUND_TICKS, request_start, round_doors } from '../src/round.ts'
import type { Noise } from '../src/senses.ts'
import { world_hold_breakers, type Outbound, type World } from '../src/world.ts'
import { MAP_TEST_OPEN, at as spot } from './helpers.ts'
import {
  world_test_entity, world_test_events, world_test_input, world_test_join, world_test_look, world_test_map,
  world_test_mid, world_test_new, world_test_on, world_test_open, world_test_rand, world_test_round, world_test_send,
  world_test_snaps, world_test_step, world_test_steps, type Mark,
} from './world_helpers.ts'

/** The last sequence number used. */
interface Seq {
  v: number
}

const thrown_by = (id: number, player: number): GameEvent => ({ kind: 'BreakerThrown', id, player })

/** Sends one input from `conn` and steps, `n` times. Returns the breaker and exit events `conn` was sent, in order. */
function breaker_test_press(w: World, conn: number, seq: Seq, n: number, buttons: number): GameEvent[] {
  const events: GameEvent[] = []
  for (let i = 0; i < n; i++) {
    seq.v += 1
    world_test_send(w, conn, world_test_input(seq.v, w.tick, 0, 0, 0, 0, buttons))
    for (const e of world_test_events(world_test_step(w), conn)) {
      if (e.kind === 'BreakerThrown' || e.kind === 'ExitOpen') events.push(e)
    }
  }
  return events
}

/** The entity as good as gone, so that nothing disturbs a long test. */
function breaker_test_no_entity(w: World): void {
  w.ent = null
}

test('breaker: a breaker is thrown by the 60th tick of holding, not the 59th, and once', () => {
  const w = world_test_round(2)
  breaker_test_no_entity(w)
  const seq = { v: 0 }
  expect(breaker_test_press(w, 1, seq, 59, BTN_INTERACT)).toEqual([])
  expect([w.players[0]!.hold, w.round.thrown]).toEqual([59, 0])
  // Let go for one tick, and it starts again.
  expect(breaker_test_press(w, 1, seq, 1, 0)).toEqual([])
  expect(w.players[0]!.hold).toBe(0)
  expect(breaker_test_press(w, 1, seq, 59, BTN_INTERACT)).toEqual([])
  expect(breaker_test_press(w, 1, seq, 1, BTN_INTERACT)).toEqual([thrown_by(0, 0)])
  expect(w.players[0]!.hold).toBe(0)
  // Held on, it stays thrown and nothing more comes of it.
  expect(breaker_test_press(w, 1, seq, 130, BTN_INTERACT)).toEqual([])
  expect(w.players[0]!.hold).toBe(0)
  expect(world_test_look(w, 2)).toMatchObject({ breakers: 1, needed: 3, doors: 1 })
})

test('breaker: each player is told of their own hold only', () => {
  const w = world_test_round(2)
  const seq = { v: 0 }
  breaker_test_press(w, 1, seq, 29, BTN_INTERACT)
  let out: Outbound[] = []
  while (w.tick % 2 === 1 || out.length === 0) {
    seq.v += 1
    world_test_send(w, 1, world_test_input(seq.v, w.tick, 0, 0, 0, 0, BTN_INTERACT))
    out = world_test_step(w)
  }
  expect(world_test_snaps(out, 1).map((s) => s.hold)).toEqual([w.players[0]!.hold])
  expect(world_test_snaps(out, 2).map((s) => s.hold)).toEqual([0])
  expect(w.players[0]!.hold).toBeGreaterThanOrEqual(30)
})

test('breaker: no breaker is thrown from 1.6 m or through a wall', () => {
  const w = world_test_round(2)
  breaker_test_no_entity(w)
  const b = w.map.breakers[0]!
  const seq = { v: 0 }
  w.players[0]!.st.pos = spot(b.x, b.z + 1.6)
  expect(breaker_test_press(w, 1, seq, 70, BTN_INTERACT)).toEqual([])
  expect(w.players[0]!.hold).toBe(0)
  w.players[0]!.st.pos = spot(b.x, b.z + 1.49)
  expect(breaker_test_press(w, 1, seq, 60, BTN_INTERACT).length).toBe(1)

  // 1 m from the breaker, on the other side of a wall.
  const marks: Mark[] = [[5, 3, 'P'], [5, 5, 'B']]
  for (let c = 0; c < 20; c++) marks.push([c, 4, '#'])
  const walled = world_test_on(world_test_map(20, 20, marks))
  world_test_join(walled, 1, 1)
  world_test_open(walled)
  breaker_test_no_entity(walled)
  expect(breaker_test_press(walled, 1, { v: 0 }, 70, BTN_INTERACT)).toEqual([])
  expect(walled.players[0]!.hold).toBe(0)
})

test('breaker: two at one breaker throw it once, for the lower id', () => {
  const w = world_test_round(2)
  breaker_test_no_entity(w)
  // The order they are kept in is not that of their ids.
  w.players.reverse()
  expect(w.players[0]!.id).toBe(1)
  const thrown: GameEvent[] = []
  for (let seq = 1; seq <= 100; seq++) {
    // The higher id has a head start of ten ticks, which it loses.
    world_test_send(w, 2, world_test_input(seq, w.tick, 0, 0, 0, 0, BTN_INTERACT))
    world_test_send(w, 1, world_test_input(seq, w.tick, 0, 0, 0, 0, seq > 10 ? BTN_INTERACT : 0))
    for (const e of world_test_events(world_test_step(w), 1)) if (e.kind === 'BreakerThrown') thrown.push(e)
    expect(w.players[0]!.hold).toBe(seq <= 10 ? seq : 0)
    expect(w.players[1]!.hold).toBe(seq <= 10 || seq >= 70 ? 0 : seq - 10)
    if (seq === 69) expect(thrown.length).toBe(0)
    if (seq === 70) expect(thrown.length).toBe(1)
  }
  expect(thrown).toEqual([thrown_by(0, 0)])
})

test('breaker: two at different breakers throw both', () => {
  const w = world_test_round(4)
  breaker_test_no_entity(w)
  const events: GameEvent[] = []
  for (let seq = 1; seq <= 60; seq++) {
    for (const conn of [1, 4]) world_test_send(w, conn, world_test_input(seq, w.tick, 0, 0, 0, 0, BTN_INTERACT))
    events.push(...world_test_events(world_test_step(w), 2))
  }
  expect(events).toEqual([thrown_by(0, 0), thrown_by(1, 3)])
  expect(w.round.thrown).toBe(3)
})

test('breaker: up to six ticks without an input pause a hold, and the seventh ends it', () => {
  for (const [silent, kept] of [[1, true], [6, true], [7, false], [30, false]] as const) {
    const w = world_test_round(2)
    breaker_test_no_entity(w)
    const seq = { v: 0 }
    breaker_test_press(w, 1, seq, 40, BTN_INTERACT)
    for (let t = 1; t <= silent; t++) {
      world_test_step(w)
      // Paused: neither forward nor back, and still what the player is told.
      expect(w.players[0]!.hold).toBe(t <= 6 ? 40 : 0)
    }
    expect(w.players[0]!.hold === 40).toBe(kept)
    // The pause is over with the next input, and the twenty ticks missing are still needed.
    const left = kept ? 20 : 60
    expect(breaker_test_press(w, 1, seq, left - 1, BTN_INTERACT)).toEqual([])
    expect(breaker_test_press(w, 1, seq, 1, BTN_INTERACT).length).toBe(1)
  }
})

test('breaker: every input that arrives starts the six ticks again', () => {
  const w = world_test_round(2)
  breaker_test_no_entity(w)
  const seq = { v: 0 }
  for (let t = 1; t < 60; t++) {
    expect(breaker_test_press(w, 1, seq, 1, BTN_INTERACT)).toEqual([])
    expect(w.players[0]!.hold).toBe(t)
    world_test_steps(w, 6)
  }
  expect(breaker_test_press(w, 1, seq, 1, BTN_INTERACT).length).toBe(1)
})

test('breaker: letting go for one input ends a hold at once, paused or not', () => {
  for (const silent of [0, 3, 6]) {
    const w = world_test_round(2)
    breaker_test_no_entity(w)
    const seq = { v: 0 }
    breaker_test_press(w, 1, seq, 40, BTN_INTERACT)
    world_test_steps(w, silent)
    expect(w.players[0]!.hold).toBe(40)
    breaker_test_press(w, 1, seq, 1, 0)
    expect(w.players[0]!.hold).toBe(0)
    // Let go and pressed again in inputs that one tick applies together: a new hold.
    breaker_test_press(w, 1, seq, 40, BTN_INTERACT)
    world_test_steps(w, 3)
    for (const buttons of [0, BTN_INTERACT]) {
      seq.v += 1
      world_test_send(w, 1, world_test_input(seq.v, w.tick, 0, 0, 0, 0, buttons))
    }
    world_test_step(w)
    expect([w.players[0]!.last_seq, w.players[0]!.hold]).toEqual([seq.v, 1])
  }
})

test('breaker: a pause does not outlast being in reach, inside or first at the breaker', () => {
  for (const what of [0, 1, 2]) {
    const w = world_test_round(2)
    breaker_test_no_entity(w)
    const seq = { v: 0 }
    // Player 1, so that there is a lower id to give way to.
    breaker_test_press(w, 2, seq, 40, BTN_INTERACT)
    world_test_step(w)
    expect(w.players[1]!.hold).toBe(40)
    if (what === 0) w.players[1]!.st.pos = world_test_mid(20, 30)
    if (what === 1) w.players[1]!.outcome = 'Caught'
    if (what === 2) world_test_send(w, 1, world_test_input(1, w.tick, 0, 0, 0, 0, BTN_INTERACT))
    world_test_step(w)
    expect(w.players[1]!.hold).toBe(0)
    if (what === 2) {
      expect(w.players[0]!.hold).toBe(1)
      // A paused hold is still a hold: the higher id does not get in between.
      breaker_test_press(w, 2, seq, 3, BTN_INTERACT)
      expect([w.players[0]!.hold, w.players[1]!.hold]).toEqual([1, 0])
    }
  }
})

test('breaker: a client that falls silent never throws, not even from the 59th tick', () => {
  const w = world_test_round(2)
  breaker_test_no_entity(w)
  breaker_test_press(w, 1, { v: 0 }, 59, BTN_INTERACT)
  world_test_steps(w, 200)
  expect([w.round.thrown, w.players[0]!.hold]).toEqual([0, 0])
})

/**
 * Ticks from starting to hold until the breaker is thrown, 0 for not within 300, by a client that sends one input a tick
 * over a connection that delivers them late, by up to `most` ticks, and in order. Also the ticks among them that had no
 * input.
 */
function breaker_test_jitter(seed: bigint, percent: number, most: number): [ticks: number, empty: number] {
  const w = world_test_round(2)
  breaker_test_no_entity(w)
  const rng: Rng = { v: seed }
  let sent = 0
  let arrived = 0
  // The tick on which each input arrives.
  const due: number[] = []
  let empty = 0
  for (let t = 1; t <= 300; t++) {
    const late = world_test_rand(rng, 100) < percent ? 1 + world_test_rand(rng, most) : 0
    due.push(Math.max(due.at(-1) ?? 0, t + late))
    sent += 1
    const first = arrived
    while (arrived < sent && due[arrived]! <= t) {
      arrived += 1
      world_test_send(w, 1, world_test_input(arrived, w.tick, 0, 0, 0, 0, BTN_INTERACT))
    }
    const before_seq = w.players[0]!.last_seq
    world_test_step(w)
    if (arrived === first && w.players[0]!.last_seq === before_seq) empty += 1
    if (w.round.thrown === 1) return [t, empty]
  }
  return [0, empty]
}

test('breaker: late packets slow a throw a little and never prevent it', () => {
  for (let seed = 1n; seed <= 40n; seed++) {
    // One in four a tick late: about a fifth of the ticks have no input.
    const [ticks, empty] = breaker_test_jitter(seed, 28, 1)
    expect(ticks).toBeGreaterThanOrEqual(60)
    expect(ticks).toBeLessThanOrEqual(90)
    expect(ticks).toBe(60 + empty)
    expect(empty).toBeGreaterThanOrEqual(5)
    // Far worse: nearly every input up to 100 ms late.
    const [bad] = breaker_test_jitter(seed, 90, 3)
    expect(bad).toBeGreaterThanOrEqual(60)
    expect(bad).toBeLessThanOrEqual(150)
  }
})

test('breaker: flooding inputs holds no faster', () => {
  for (const each of [3, 5]) {
    const w = world_test_round(2)
    breaker_test_no_entity(w)
    let seq = 0
    for (let t = 1; t <= 60; t++) {
      for (let k = 0; k < each; k++) {
        seq += 1
        world_test_send(w, 1, world_test_input(seq, w.tick, 0, 0, 0, 0, BTN_INTERACT))
      }
      world_test_step(w)
      expect(w.round.thrown === 1).toBe(t === 60)
    }
  }
})

test('breaker: nothing is thrown outside the round, or by someone who is not in it', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  world_test_join(w, 2, 2)
  const seq = { v: 0 }
  const p = w.players[0]!
  expect(breaker_test_press(w, 1, seq, 70, BTN_INTERACT)).toEqual([])
  expect(p.hold).toBe(0)
  request_start(w.round, 2, [])
  expect(breaker_test_press(w, 1, seq, 149, BTN_INTERACT)).toEqual([])
  expect([w.round.phase, p.hold]).toEqual(['Countdown', 0])
  // The hold begins with the round, not before.
  breaker_test_press(w, 1, seq, 1, BTN_INTERACT)
  expect([w.round.phase, p.hold]).toEqual(['Round', 0])
  breaker_test_press(w, 1, seq, 30, BTN_INTERACT)
  expect(p.hold).toBe(30)
  p.outcome = 'Caught'
  expect(breaker_test_press(w, 1, seq, 70, BTN_INTERACT)).toEqual([])
  expect(p.hold).toBe(0)
  p.outcome = 'Inside'
  breaker_test_press(w, 1, seq, 30, BTN_INTERACT)
  w.round.phase_ticks = ROUND_TICKS - 1
  expect(breaker_test_press(w, 1, seq, 70, BTN_INTERACT)).toEqual([])
  expect([w.round.phase, p.hold]).toEqual(['Results', 0])
  expect(w.round.thrown).toBe(0)
})

test('breaker: a lone player opens the exit with two breakers, and may throw the third', () => {
  const w = world_test_round(1)
  breaker_test_no_entity(w)
  expect(world_test_look(w, 1).needed).toBe(2)
  const seq = { v: 0 }
  expect(breaker_test_press(w, 1, seq, 60, BTN_INTERACT).length).toBe(1)
  expect(round_doors(w.round).exit).toBe(false)
  w.players[0]!.st.pos = w.map.breakers[2]!
  expect(breaker_test_press(w, 1, seq, 60, BTN_INTERACT)).toEqual([thrown_by(2, 0), { kind: 'ExitOpen' }])
  // Only what was thrown is reported as thrown.
  expect(world_test_look(w, 1)).toMatchObject({ breakers: 5, doors: 3 })
  w.players[0]!.st.pos = w.map.breakers[1]!
  expect(breaker_test_press(w, 1, seq, 60, BTN_INTERACT)).toEqual([thrown_by(1, 0)])
  expect(w.round.thrown).toBe(7)
})

test('breaker: the third breaker opens the exit, which until then is a wall', () => {
  const w = world_test_round(2)
  breaker_test_no_entity(w)
  // Walks at the exit cell, at r = 20, from just above it.
  let seq = 0
  for (const thrown of [3, 7]) {
    w.players[0]!.st.pos = spot(2.75, 9)
    w.round.thrown = 3
    if (thrown === 7) {
      const at = w.players[1]!.st.pos
      w.players[1]!.st.pos = w.map.breakers[2]!
      expect(breaker_test_press(w, 2, { v: 0 }, 60, BTN_INTERACT)).toEqual([thrown_by(2, 1), { kind: 'ExitOpen' }])
      w.players[1]!.st.pos = at
    }
    for (let i = 0; i < 40; i++) {
      seq += 1
      world_test_send(w, 1, world_test_input(seq, w.tick, 0, 127, 0, 0, 0))
      world_test_step(w)
    }
    if (thrown === 3) {
      const blocked_at = w.players[0]!.st.pos.z
      expect(w.players[0]!.outcome).toBe('Inside')
      expect(blocked_at).toBeLessThanOrEqual(f(10 - RADIUS))
      expect(blocked_at).toBeGreaterThan(9.6)
    } else {
      expect(w.players[0]!.outcome).toBe('Escaped')
    }
  }
})

/** Whether a dormant entity is woken by a breaker being thrown `metres` away. */
function breaker_test_wakes(metres: number, wall: boolean): boolean {
  const marks: Mark[] = [[5, 3, 'P'], [5, 4, 'B']]
  // With a gap at the far end, so that it can walk to what it hears.
  if (wall) for (let c = 0; c < 39; c++) marks.push([c, 8, '#'])
  const w = world_test_on(world_test_map(40, 80, marks))
  world_test_join(w, 1, 1)
  world_test_join(w, 2, 2)
  world_test_open(w)
  const b = w.map.breakers[0]!
  w.players[0]!.st.pos = b
  w.players[0]!.hold = BREAKER_HOLD - 1
  w.ent = { ...entity_spawn(w.map, [], 7n, MAP_TEST_OPEN), pos: spot(b.x, b.z + metres) }
  expect(breaker_test_press(w, 1, { v: 0 }, 1, BTN_INTERACT).length).toBe(1)
  const after = world_test_entity(w)
  if (after.state === 'Dormant') return false
  expect(after.state).toBe('Investigate')
  expect(dist(after.target, b)).toBeLessThan(0.001)
  return true
}

test('breaker: the entity hears a breaker thrown at 29 m and not at 31, or half that through a wall', () => {
  expect(breaker_test_wakes(29, false)).toBe(true)
  expect(breaker_test_wakes(31, false)).toBe(false)
  expect(breaker_test_wakes(14.5, true)).toBe(true)
  expect(breaker_test_wakes(15.5, true)).toBe(false)
})

test('breaker: the exit makes a noise of its own as it opens', () => {
  const w = world_test_round(2)
  w.round.thrown = 3
  w.players[0]!.st.pos = w.map.breakers[2]!
  w.players[0]!.hold = BREAKER_HOLD - 1
  const noises: Noise[] = []
  const ev: GameEvent[] = []
  world_hold_breakers(w, [0], noises, ev)
  expect([noises.length, ev.length]).toEqual([2, 2])
  expect(noises[0]).toEqual({ pos: w.map.breakers[2], radius: 30 })
  expect(noises[1]!.radius).toBe(20)
  expect(dist(noises[1]!.pos, world_test_mid(5, 20))).toBeLessThan(0.001)
})

test('breaker: a press in an input that a full queue pushed out still counts, for one tick', () => {
  const w = world_test_round(2)
  breaker_test_no_entity(w)
  const p = w.players[0]!
  // Twelve at once, held only in the first.
  for (let seq = 1; seq <= 12; seq++) {
    world_test_send(w, 1, world_test_input(seq, w.tick, 0, 0, 0, 0, seq === 1 ? BTN_INTERACT : 0))
  }
  world_test_step(w)
  expect(p.hold).toBe(1)
  world_test_steps(w, 11)
  expect(p.last_seq).toBe(12)
  expect(p.hold).toBe(0)
  // Pushed out one after another, held in all: one a tick is all it is worth.
  for (let seq = 13; seq <= 30; seq++) world_test_send(w, 1, world_test_input(seq, w.tick, 0, 0, 0, 0, BTN_INTERACT))
  world_test_step(w)
  expect(p.hold).toBe(1)
})

test("breaker: a press and release within one tick's inputs is no hold", () => {
  const w = world_test_round(2)
  world_test_steps(w, 4)
  for (const [seq, buttons] of [[1, BTN_INTERACT], [2, 0]] as const) {
    world_test_send(w, 1, world_test_input(seq, w.tick, 0, 0, 0, 0, buttons))
  }
  // Both are applied in this tick, and the newest has let go.
  world_test_step(w)
  expect([w.players[0]!.last_seq, w.players[0]!.hold]).toEqual([2, 0])
})

test('breaker: neither a hold nor a pushed-out press outlives its connection', () => {
  const w = world_test_round(2)
  const seq = { v: 0 }
  breaker_test_press(w, 1, seq, 30, BTN_INTERACT)
  expect(w.players[0]!.hold).toBe(30)
  for (let i = 0; i < 12; i++) {
    seq.v += 1
    world_test_send(w, 1, world_test_input(seq.v, w.tick, 0, 0, 0, 0, seq.v === 32 ? BTN_INTERACT : 0))
  }
  // Taken over in the same tick.
  expect(world_test_join(w, 9, 1)).toBe(0)
  expect(w.players[0]!.hold).toBe(0)
  world_test_send(w, 9, world_test_input(1, w.tick, 0, 0, 0, 0, 0))
  world_test_step(w)
  expect([w.players[0]!.last_seq, w.players[0]!.hold]).toEqual([1, 0])
})
