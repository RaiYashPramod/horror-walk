import { expect, test } from 'vitest'
import type { GameEvent } from '../src/codec.ts'
import type { MallMap } from '../src/map.ts'
import { Trap } from '../src/num.ts'
import {
  breaker_in_reach, gate_open, gate_opens_this_tick, outcome_wire, phase_wire, request_start, round_doors, round_new,
  round_score, seconds_left, speed_stage, throw_breaker, tick_round, time_left_s, type Round,
} from '../src/round.ts'
import { at } from './helpers.ts'
import { world_test_map, world_test_mid } from './world_helpers.ts'

/** Ticks `n` times with `living` players inside. */
function round_test_run(r: Round, n: number, living: number, ev: GameEvent[]): void {
  for (let i = 0; i < n; i++) tick_round(r, living, ev)
}

/** A round that has just opened the gate, for `players` players. */
function round_test_started(players: number): Round {
  const r = round_new()
  const ev: GameEvent[] = []
  request_start(r, players, ev)
  round_test_run(r, 150, players, ev)
  expect(r.phase).toBe('Round')
  return r
}

const round_test_countdowns = (ev: readonly GameEvent[]): number[] =>
  ev.flatMap((e) => (e.kind === 'Countdown' ? [e.seconds] : []))

test('phase and outcome wire values', () => {
  expect(phase_wire('Lobby')).toBe(0)
  expect(phase_wire('Countdown')).toBe(1)
  expect(phase_wire('Round')).toBe(2)
  expect(phase_wire('Results')).toBe(3)
  expect(outcome_wire('InLobby')).toBe(0)
  expect(outcome_wire('Inside')).toBe(1)
  expect(outcome_wire('Escaped')).toBe(2)
  expect(outcome_wire('Caught')).toBe(3)
  expect(outcome_wire('Spectating')).toBe(4)
})

test('a new round is a closed lobby with nothing thrown', () => {
  const r = round_new()
  expect(r.phase).toBe('Lobby')
  expect([r.light_stage, speed_stage(r)]).toEqual([0, 0])
  expect(round_doors(r)).toEqual({ gate: false, exit: false })
  expect([r.thrown, r.needed]).toEqual([0, 3])
  expect([time_left_s(r), seconds_left(r)]).toEqual([0, 0])
})

test('start is ignored without a lobby player or outside the lobby', () => {
  const r = round_new()
  const ev: GameEvent[] = []
  request_start(r, 0, ev)
  expect(r.phase).toBe('Lobby')
  expect(ev.length).toBe(0)
  request_start(r, 1, ev)
  expect(r.phase).toBe('Countdown')
  round_test_run(r, 10, 1, ev)
  // A second request neither restarts the countdown, repeats its event nor recounts the players.
  request_start(r, 4, ev)
  expect([r.phase_ticks, r.needed]).toEqual([10, 2])
  expect(ev.length).toBe(1)
  round_test_run(r, 140, 1, ev)
  request_start(r, 1, ev)
  expect(r.phase).toBe('Round')
  round_test_run(r, 1, 0, ev)
  request_start(r, 1, ev)
  expect(r.phase).toBe('Results')
  expect(round_test_countdowns(ev).length).toBe(5)
})

test('the lobby idles', () => {
  const r = round_new()
  const ev: GameEvent[] = []
  round_test_run(r, 1000, 0, ev)
  expect(r.phase).toBe('Lobby')
  expect(ev.length).toBe(0)
})

test('countdown emits five events a second apart and opens the gate at tick 150', () => {
  const r = round_new()
  const ev: GameEvent[] = []
  request_start(r, 1, ev)
  expect(round_test_countdowns(ev).length).toBe(1)
  round_test_run(r, 29, 0, ev)
  expect(round_test_countdowns(ev).length).toBe(1)
  round_test_run(r, 1, 0, ev)
  expect(round_test_countdowns(ev).length).toBe(2)
  round_test_run(r, 119, 0, ev)
  expect(r.phase).toBe('Countdown')
  expect(gate_open(r)).toBe(false)
  round_test_run(r, 1, 1, ev)
  expect(r.phase).toBe('Round')
  expect(r.phase_ticks).toBe(0)
  expect(round_doors(r)).toEqual({ gate: true, exit: false })
  expect(round_test_countdowns(ev)).toEqual([5, 4, 3, 2, 1])
  expect(ev.length).toBe(5)
})

test('the gate is announced for exactly the tick that opens it', () => {
  const r = round_new()
  const ev: GameEvent[] = []
  expect(gate_opens_this_tick(r)).toBe(false)
  request_start(r, 1, ev)
  let announced = 0
  while (r.phase === 'Countdown') {
    const opens = gate_opens_this_tick(r)
    tick_round(r, 1, ev)
    expect(opens).toBe(gate_open(r))
    if (opens) announced += 1
  }
  expect(announced).toBe(1)
  expect(gate_opens_this_tick(r)).toBe(false)
})

test('lights fail once at ticks 7200 and 10800, and the entity speeds up with them', () => {
  const r = round_test_started(1)
  const ev: GameEvent[] = []
  round_test_run(r, 7199, 1, ev)
  expect([r.light_stage, speed_stage(r)]).toEqual([0, 0])
  expect(ev.length).toBe(0)
  round_test_run(r, 1, 1, ev)
  expect([r.light_stage, speed_stage(r)]).toEqual([1, 1])
  expect(ev.length).toBe(1)
  round_test_run(r, 3599, 1, ev)
  expect(r.light_stage).toBe(1)
  round_test_run(r, 1, 1, ev)
  expect([r.light_stage, speed_stage(r)]).toEqual([2, 2])
  round_test_run(r, 3599, 1, ev)
  expect(ev).toEqual([{ kind: 'LightsFail', stage: 1 }, { kind: 'LightsFail', stage: 2 }])
})

test('the round ends when time is up', () => {
  const r = round_test_started(1)
  const ev: GameEvent[] = []
  expect([time_left_s(r), seconds_left(r)]).toEqual([480, 480])
  round_test_run(r, 1, 1, ev)
  // The clock rounds up, the score down.
  expect([time_left_s(r), seconds_left(r)]).toEqual([480, 479])
  round_test_run(r, 29, 1, ev)
  expect([time_left_s(r), seconds_left(r)]).toEqual([479, 479])
  round_test_run(r, 14369, 1, ev)
  expect(r.phase).toBe('Round')
  expect([time_left_s(r), seconds_left(r)]).toEqual([1, 0])
  round_test_run(r, 1, 1, ev)
  expect(r.phase).toBe('Results')
  expect(r.phase_ticks).toBe(0)
  expect(gate_open(r)).toBe(false)
  expect([time_left_s(r), seconds_left(r)]).toEqual([0, 0])
  // Out of the ordinary, but not a trap.
  r.phase = 'Round'
  r.phase_ticks = 0xffffffff
  expect([time_left_s(r), seconds_left(r)]).toEqual([0, 0])
})

test('the round ends the tick nobody is left inside', () => {
  const r = round_test_started(2)
  const ev: GameEvent[] = []
  round_test_run(r, 100, 2, ev)
  expect(r.phase).toBe('Round')
  round_test_run(r, 1, 0, ev)
  expect(r.phase).toBe('Results')
  expect(r.phase_ticks).toBe(0)
  expect(gate_open(r)).toBe(false)
})

test('the round ends at once when nobody is inside as it starts', () => {
  const r = round_new()
  const ev: GameEvent[] = []
  request_start(r, 1, ev)
  round_test_run(r, 149, 0, ev)
  expect(r.phase).toBe('Countdown')
  round_test_run(r, 1, 0, ev)
  expect(r.phase).toBe('Results')
  expect(r.phase_ticks).toBe(0)
})

test('results last 450 ticks, then the lobby has everything as it was', () => {
  const r = round_test_started(1)
  const ev: GameEvent[] = []
  round_test_run(r, 10800, 1, ev)
  throw_breaker(r, 0, 0, ev)
  throw_breaker(r, 1, 0, ev)
  round_test_run(r, 1, 0, ev)
  round_test_run(r, 449, 0, ev)
  expect(r.phase).toBe('Results')
  expect([r.light_stage, r.thrown, round_doors(r).exit]).toEqual([2, 3, true])
  round_test_run(r, 1, 0, ev)
  expect(r.phase).toBe('Lobby')
  expect([r.phase_ticks, r.light_stage]).toEqual([0, 0])
  expect([r.thrown, r.needed, round_doors(r).exit]).toEqual([0, 3, false])
})

test('the exit opens at the third breaker, or the second for one player, and once', () => {
  for (let players = 1; players <= 4; players++) {
    const r = round_test_started(players)
    const needed = players === 1 ? 2 : 3
    expect(r.needed).toBe(needed)
    for (const [nth, id] of [[1, 2], [2, 0], [3, 1]] as const) {
      const ev: GameEvent[] = []
      expect(throw_breaker(r, id, 3, ev)).toBe(nth === needed)
      expect(r.exit_open).toBe(nth >= needed)
      const thrown: GameEvent = { kind: 'BreakerThrown', id, player: 3 }
      expect(ev).toEqual(nth === needed ? [thrown, { kind: 'ExitOpen' }] : [thrown])
    }
    expect(r.thrown).toBe(7)
  }
})

/** 10 m x 10 m of floor with breakers at (4, 4) and (15, 15), and a wall beyond the first at c = 6. */
function round_test_floor(): MallMap {
  return world_test_map(20, 20, [[4, 4, 'B'], [15, 15, 'B'], [6, 3, '#'], [6, 4, '#'], [6, 5, '#']])
}

test('a breaker is in reach within 1.5 m and not at 1.6 m, nor through a wall, nor once thrown', () => {
  const m = round_test_floor()
  const r = round_test_started(2)
  const b = world_test_mid(4, 4)
  expect(breaker_in_reach(r, m, b)).toBe(0)
  expect(breaker_in_reach(r, m, at(b.x, b.z + 1.5))).toBe(0)
  expect(breaker_in_reach(r, m, at(b.x, b.z + 1.6))).toBeNull()
  // 1.3 m away on the other side of the wall, and as far on this side.
  expect(breaker_in_reach(r, m, at(b.x + 1.3, b.z))).toBeNull()
  expect(breaker_in_reach(r, m, at(b.x - 1.3, b.z))).toBe(0)
  expect(breaker_in_reach(r, m, world_test_mid(15, 14))).toBe(1)
  for (const bad of [at(NaN, b.z), at(Infinity, b.z), at(-1, -1)]) expect(breaker_in_reach(r, m, bad)).toBeNull()
  throw_breaker(r, 0, 0, [])
  expect(breaker_in_reach(r, m, b)).toBeNull()
  expect(breaker_in_reach(r, m, world_test_mid(15, 14))).toBe(1)
})

test('breakers after the eighth cannot be thrown, and do not trap', () => {
  const m = world_test_map(12, 3, Array.from({ length: 12 }, (_, c) => [c, 0, 'B'] as const))
  expect(m.breakers.length).toBe(12)
  const r = round_test_started(2)
  let thrown = 0
  for (let c = 0; c < 12; c++) {
    for (;;) {
      const id = breaker_in_reach(r, m, world_test_mid(c, 0))
      if (id === null) break
      expect(id).toBeLessThan(8)
      throw_breaker(r, id, 0, [])
      thrown += 1
    }
  }
  expect([thrown, r.thrown]).toEqual([8, 255])
})

test('the score is 100 an escape and the seconds the last one had left', () => {
  expect(round_score([])).toBe(0)
  expect(round_score([75])).toBe(175)
  expect(round_score([0])).toBe(100)
  // Whatever order the players are in.
  expect(round_score([300, 75])).toBe(275)
  expect(round_score([75, 300, 80])).toBe(375)
  expect(round_score([480, 480, 480, 480])).toBe(880)
  // Capped, not wrapped.
  expect(round_score([65535, 65535])).toBe(65535)
})

test('throwing a breaker that has no bit throws', () => {
  expect(() => throw_breaker(round_new(), 8, 0, [])).toThrow(Trap)
})
