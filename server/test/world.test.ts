// Its shared helpers are in `world_helpers.ts`.
import { expect, test } from 'vitest'
import { BTN_FLASH, BTN_INTERACT, BTN_SPRINT, to_units, type GameEvent } from '../src/codec.ts'
import { ENTITY_GRAB_TICKS, entity_spawn } from '../src/entity.ts'
import { history_record } from '../src/history.ts'
import { circle_blocked, dist, type Vec2 } from '../src/map.ts'
import { generate_maze, maze_ascii, type Rng } from '../src/maze.ts'
import { DT, RADIUS, SPRINT, WALK } from '../src/move.ts'
import { f } from '../src/num.ts'
import {
  BREAKER_HOLD, RESULTS_TICKS, ROUND_TICKS, request_start, round_doors, type Outcome, type Phase,
} from '../src/round.ts'
import type { Noise } from '../src/senses.ts'
import { SESSION_VERSION, session_name } from '../src/session.ts'
import {
  WORLD_ALIVE, WORLD_CAUGHT, WORLD_CONNECTED, WORLD_ESCAPED, World, world_derive, world_judge_grab, world_lobby_count,
  world_move_players, world_seen, type Outbound,
} from '../src/world.ts'
import { MAP_TEST_OPEN, at as spot, check } from './helpers.ts'
import {
  lifecycle_test_sizes, world_test_closed, world_test_decode, world_test_entity, world_test_events, world_test_hall,
  world_test_hello, world_test_hunter, world_test_input, world_test_join, world_test_kinds, world_test_knock,
  world_test_look, world_test_map, world_test_mid, world_test_new, world_test_on, world_test_open, world_test_rand,
  world_test_rejected, world_test_results, world_test_rosters, world_test_round, world_test_send, world_test_snaps,
  world_test_step, world_test_steps, world_test_to, world_test_welcomes,
} from './world_helpers.ts'

const U32_MAX = 0xffffffff
const U64_MAX = 0xffffffffffffffffn

const world_test_caught = (events: readonly GameEvent[]): number => events.filter((e) => e.kind === 'Caught').length

function expect_near(a: number, b: number): void {
  expect(Math.abs(a - b)).toBeLessThan(0.001)
}

const low_half = (v: bigint): number => Number(v & 0xffff_ffffn)

// Joining and leaving.

test('world: hello brings Welcome, Roster and MapData', () => {
  const w = world_test_new()
  world_test_steps(w, 3)
  expect(world_test_to(world_test_knock(w, 9, 1), 9)).toEqual([
    {
      kind: 'Welcome',
      w: {
        ver: 3, player_id: 0, tick: 3, tick_hz: 30, snap_hz: 15, phase: 0, seed_lo: 0,
        flicker_seed: low_half(world_derive(7n, 0n)),
      },
    },
    { kind: 'Roster', rows: [{ id: 0, name: 'p1' }] },
    { kind: 'MapData', part: 0, parts: 1 },
  ])
  expect(w.players[0]!.outcome).toBe('InLobby')
})

test('world: four players get ids 0 to 3 at distinct spawns and the fifth is rejected', () => {
  const w = world_test_new()
  for (let i = 0; i < 4; i++) expect(world_test_join(w, i + 1, i + 1)).toBe(i)
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < i; j++) expect(dist(w.players[i]!.st.pos, w.players[j]!.st.pos)).toBeGreaterThan(f(0.6))
  }
  const out = world_test_knock(w, 5, 5)
  expect(world_test_kinds(out, 5)).toBe('X')
  expect(world_test_rejected(out, 5)).toBe(1)
  expect(w.players.length).toBe(4)
  // Nobody else hears of it.
  expect(out.length).toBe(1)
})

test("world: a newcomer's roster reaches everyone", () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  const out = world_test_knock(w, 2, 2)
  expect(world_test_kinds(out, 1)).toBe('R')
  expect(world_test_kinds(out, 2)).toBe('WRM')
})

test("world: Welcome carries the low half of the maze's seed", () => {
  const w = world_test_on(generate_maze(0x1_0000_0007n, 9))
  const out = world_test_knock(w, 1, 1)
  expect(world_test_kinds(out, 1)).toBe('WRM')
  expect(world_test_welcomes(out, 1)[0]!.seed_lo).toBe(low_half(w.map.seed))
  expect(w.map.seed >= 0x1_0000_0007n).toBe(true)
})

test('world: another version is rejected', () => {
  const w = world_test_new()
  for (const [conn, ver] of [[3, 1], [4, 2], [5, 4]] as const) {
    w.on_open(conn)
    expect(world_test_rejected(world_test_send(w, conn, world_test_hello(ver, 9, 'x')), conn)).toBe(2)
  }
  expect(w.players).toEqual([])
})

test('world: a malformed hello is rejected', () => {
  const long = world_test_hello(SESSION_VERSION, 1, '0123456789abcdefg')
  const not_utf8 = world_test_hello(SESSION_VERSION, 1, 'ab')
  not_utf8[35] = 0xff
  const w = world_test_new()
  for (const [i, bad] of [long, not_utf8, [1]].entries()) {
    const conn = i + 1
    w.on_open(conn)
    expect(world_test_rejected(world_test_send(w, conn, bad), conn)).toBe(3)
  }
  expect(w.players).toEqual([])
})

test("world: a live token's player is taken over by the newer connection", () => {
  const w = world_test_round(2)
  const p = w.players[0]!
  world_test_send(w, 1, world_test_input(900, w.tick, 0, 127, 0, 0, 0))
  world_test_step(w)
  const was = p.st.pos
  // Still queued when the connection is replaced, so never applied.
  world_test_send(w, 1, world_test_input(901, w.tick, 0, 127, 0, 0, 0))

  const out = world_test_knock(w, 7, 1)
  expect(world_test_closed(out, 1)).toBe(4001)
  expect(world_test_kinds(out, 1)).toBe('')
  expect(world_test_closed(out, 7)).toBeNull()
  expect(world_test_kinds(out, 7)).toBe('WRM')
  expect(world_test_kinds(out, 2)).toBe('R')
  expect(world_test_welcomes(out, 7)[0]!.player_id).toBe(0)
  expect(w.players.length).toBe(2)
  expect(p.outcome).toBe('Inside')
  world_test_step(w)
  expect(p.st.pos).toEqual(was)

  // Neither its last words nor its close, when noticed, touch the player.
  expect(world_test_send(w, 1, world_test_input(902, w.tick, 0, 127, 0, 0, 0))).toEqual([])
  w.on_close(1)
  world_test_steps(w, 301)
  expect(w.players.length).toBe(2)
  expect([w.players[0]!.conn, w.players[0]!.gone_ticks]).toEqual([7, 0])
  expect(w.players[0]!.last_seq).toBe(0)

  world_test_send(w, 7, world_test_input(1, w.tick, 0, 127, 0, 0, 0))
  expect(world_test_look(w, 7).ack_seq).toBe(1)
  expect(w.players[0]!.st.pos.z).toBeGreaterThan(was.z)
})

test('world: a token differing in its last byte is another player', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  const other = world_test_hello(SESSION_VERSION, 1, 'x')
  other[17] = 2
  w.on_open(2)
  expect(world_test_kinds(world_test_send(w, 2, other), 2)).toBe('WRM')
  expect(w.players.length).toBe(2)
})

test('world: a connection cannot take two places, but may repeat its hello', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  // Nothing back, to anyone, however often it is said.
  world_test_join(w, 2, 2)
  for (let i = 0; i < 20; i++) expect(world_test_send(w, 1, world_test_hello(SESSION_VERSION, 1, 'new'))).toEqual([])
  expect(w.players.length).toBe(2)
  expect([w.players[0]!.conn, w.players[0]!.name]).toEqual([1, 'p1'])
  // Neither a new token nor someone else's.
  expect(world_test_closed(world_test_send(w, 1, world_test_hello(SESSION_VERSION, 3, 'x')), 1)).toBe(1008)
  expect(world_test_join(w, 3, 1)).toBe(0)
  expect(world_test_closed(world_test_send(w, 3, world_test_hello(SESSION_VERSION, 2, 'x')), 3)).toBe(1008)
  expect(w.players.length).toBe(2)
  expect(w.players[1]!.conn).toBe(2)
})

test('world: anything before hello closes the connection, and nothing after that counts', () => {
  const w = world_test_new()
  const early = [world_test_input(1, 0, 0, 127, 0, 0, 0), [3, 0, 0, 0, 0, 0, 0, 0, 0], [4], [], [99]]
  for (const [i, payload] of early.entries()) {
    const conn = i + 1
    w.on_open(conn)
    const out = world_test_send(w, conn, payload)
    expect(out.length).toBe(1)
    expect(out[0]!.bytes.len()).toBe(0)
    expect(world_test_closed(out, conn)).toBe(1008)
    expect(world_test_send(w, conn, world_test_hello(SESSION_VERSION, 1, 'late'))).toEqual([])
  }
  expect(w.players).toEqual([])
  expect(w.round.phase).toBe('Lobby')
})

test('world: garbage from a player closes the connection but keeps the player', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  expect(world_test_closed(world_test_send(w, 1, [2, 1]), 1)).toBe(1008)
  expect(w.players.length).toBe(1)
  expect(w.players[0]!.conn).toBeNull()
  // The transport's own report of the close changes nothing.
  w.on_close(1)
  expect(world_test_join(w, 2, 1)).toBe(0)
})

test('world: ping is answered with the time since the start', () => {
  const w = new World(world_test_hall(), 7n, 5_000_000_000n)
  world_test_join(w, 1, 1)
  world_test_steps(w, 4)
  const ping = Uint8Array.of(3, 7, 0, 0, 0, 0xe8, 3, 0, 0)
  const times: [bigint, number][] = [
    [5_000_000_000n, 0], [6_234_999_999n, 1234], [1n, 0],
    // 2^32 ms and a bit: truncated.
    [5_000_000_000n + 4_294_967_300n * 1_000_000n, 4],
  ]
  for (const [now, want] of times) {
    const out: Outbound[] = []
    w.on_message(1, ping, now, out)
    expect(world_test_to(out, 1)).toEqual([{ kind: 'Pong', nonce: 7, client_ms: 1000, server_ms: want, tick: 4 }])
  }
  const out: Outbound[] = []
  w.on_message(1, ping, U64_MAX, out)
  expect(out.length).toBe(1)
})

// Hostile bytes.

/** Up to 39 random bytes; if `typed`, the first is a real message type, to reach past the first check. */
function world_test_payload(rng: Rng, typed: boolean): number[] {
  const payload = Array.from({ length: world_test_rand(rng, 40) }, () => world_test_rand(rng, 256))
  if (payload.length > 0 && typed) payload[0] = world_test_rand(rng, 4) + 1
  return payload
}

test('world: 2000 random payloads never trap and never create a player', () => {
  const w = world_test_new()
  const rng = { v: 20261229n }
  for (let n = 0; n < 2000; n++) {
    const payload = world_test_payload(rng, n % 2 === 0)
    w.on_open(n)
    world_test_send(w, n, payload)
    if (n % 50 === 0) world_test_step(w)
    w.on_close(n)
  }
  expect(w.players).toEqual([])
  expect(w.conns).toEqual([])
})

test('world: random payloads from a player in a round never trap', () => {
  const w = world_test_round(1)
  const rng = { v: 4242n }
  for (let n = 0; n < 2000; n++) {
    const conn = w.players[0]!.conn ?? n + 100
    if (w.players[0]!.conn === null) expect(world_test_join(w, conn, 1)).toBe(0)
    for (const o of world_test_send(w, conn, world_test_payload(rng, n % 2 === 0))) {
      if (o.bytes.len() > 0) world_test_decode(o.bytes.view_of())
    }
    world_test_step(w)
    expect(w.players.length).toBe(1)
  }
})

test('world: extreme and malformed messages through every phase never trap or leave the floor', () => {
  const w = World.new(7n, 0n)
  const rng = { v: 99n }
  const words = [0, 1, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff]
  const axes = [0, 1, 127, 128, 129, 255]
  const halves = [0, 1, 16384, 32767, 32768, 49152, 65535]
  const names = ['', '0123456789abcdef', 'éééééééé']
  const one_of = <T>(xs: readonly T[]): T => xs[world_test_rand(rng, xs.length)]!
  // Countdown, Round, Results and a Lobby after them.
  const reached = [false, false, false, false]
  for (let n = 0; n < 6000; n++) {
    const conn = world_test_rand(rng, 6)
    const pick = world_test_rand(rng, 40)
    w.on_open(conn)
    // Tokens are not tied to connections, so takeovers and second places happen.
    const token = world_test_rand(rng, 6)
    const msg: number[] = pick < 3
      ? [...world_test_hello(SESSION_VERSION, token, names[pick]!)]
      : pick === 3
        ? [4]
        : [...world_test_input(
          pick < 12 ? one_of(words) : n,
          pick < 30 ? one_of(words) : w.tick,
          one_of(axes), one_of(axes), one_of(halves), one_of(halves), world_test_rand(rng, 256),
        )]
    // Now and then one is damaged: cut short, lengthened, or with a byte overwritten.
    if (world_test_rand(rng, 100) === 0) {
      const how = world_test_rand(rng, 3)
      if (how === 0) {
        msg.pop()
      } else if (how === 1) {
        msg.push(world_test_rand(rng, 256))
      } else if (msg.length > 0) {
        const i = world_test_rand(rng, msg.length)
        msg[i] = world_test_rand(rng, 256)
      }
    }
    for (const o of world_test_send(w, conn, msg)) if (o.bytes.len() > 0) world_test_decode(o.bytes.view_of())
    if (pick === 4) w.on_close(conn)
    for (const o of world_test_step(w)) world_test_decode(o.bytes.view_of())
    // Rounds are far too long to run out on their own: end one now and then.
    if (w.round.phase === 'Round' && w.round.phase_ticks > 400) w.round.phase_ticks = ROUND_TICKS - 1
    const phase: Phase = w.round.phase
    if (phase === 'Countdown') reached[0] = true
    else if (phase === 'Round') reached[1] = true
    else if (phase === 'Results') reached[2] = true
    else if (reached[2]) reached[3] = true
    check(w.players.length <= 4)
    for (const p of w.players) {
      check(p.queue.length <= 8)
      check(p.hold < BREAKER_HOLD)
      // The gate shuts on those who were caught in it.
      if (p.outcome !== 'InLobby' && p.outcome !== 'Inside') continue
      check(!circle_blocked(w.map, p.st.pos, RADIUS, round_doors(w.round)), `off the floor after message ${n}`)
    }
  }
  // It was a game, not a string of refusals.
  expect(reached).toEqual([true, true, true, true])
})

// Inputs.

test('world: thirty forward inputs move 2.2 m and are acknowledged', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  const from = w.players[0]!.st.pos
  for (let seq = 1; seq <= 30; seq++) {
    expect(world_test_send(w, 1, world_test_input(seq, w.tick, 0, 127, 0, 0, 0))).toEqual([])
    for (const s of world_test_snaps(world_test_step(w), 1)) expect([s.ack_seq, s.tick]).toEqual([seq, seq])
  }
  const s = world_test_look(w, 1)
  expect(s.ack_seq).toBe(30)
  expect(s.stamina).toBe(255)
  expect_near(w.players[0]!.st.pos.z - from.z, 2.2)
  expect(s.players[0]!.z).toBe(to_units(f(from.z + f(2.2))))
  expect(s.players[0]!.flags).toBe(WORLD_CONNECTED)
})

test('world: a burst of 300 inputs moves two steps a tick and ten in all', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  const from = w.players[0]!.st.pos.z
  for (let seq = 1; seq <= 300; seq++) world_test_send(w, 1, world_test_input(seq, 0, 0, 127, 0, 0, 0))
  expect(w.players[0]!.queue.length).toBe(8)
  const step = 2.2 / 30
  world_test_step(w)
  const first = w.players[0]!.st.pos.z - from
  expect(first).toBeGreaterThan(0)
  expect(first).toBeLessThanOrEqual(2 * step + 0.001)
  world_test_steps(w, 60)
  expect(w.players[0]!.st.pos.z - from).toBeLessThanOrEqual(10 * step + 0.001)
  // The newest survive.
  expect(w.players[0]!.last_seq).toBe(300)
})

test('world: stale and repeated inputs are ignored, up to the last sequence number', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  const p = w.players[0]!
  // The repeat arrives while the first is still queued.
  for (const seq of [5, 5, 4, 0]) world_test_send(w, 1, world_test_input(seq, 0, 0, 127, 0, 0, 0))
  expect(p.queue.length).toBe(1)
  world_test_step(w)
  for (const seq of [5, 1]) world_test_send(w, 1, world_test_input(seq, 0, 0, 127, 0, 0, 0))
  expect(p.queue.length).toBe(0)
  for (const seq of [U32_MAX - 1, U32_MAX, U32_MAX, 0, 6]) {
    world_test_send(w, 1, world_test_input(seq, 0, 0, 127, 0, 0, 0))
  }
  expect(p.queue.length).toBe(2)
  world_test_steps(w, 2)
  expect(world_test_look(w, 1).ack_seq).toBe(U32_MAX)
})

test('world: without inputs a player stands still', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  world_test_send(w, 1, world_test_input(1, 0, 127, 127, 0, 0, 1))
  world_test_step(w)
  const at_rest = w.players[0]!.st.pos
  world_test_steps(w, 90)
  expect(w.players[0]!.st.pos).toEqual(at_rest)
  expect(world_test_look(w, 1).ack_seq).toBe(1)
})

test('world: snapshots go out on even ticks in every phase', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  for (let i = 0; i < 10; i++) {
    const snaps = world_test_kinds(world_test_step(w), 1)
    expect(snaps).toBe(w.tick % 2 === 0 ? 'S' : '')
  }
  expect(world_test_snaps(world_test_open(w), 1).length).toBe(75)
  w.round.phase_ticks = ROUND_TICKS - 1
  world_test_step(w)
  expect(w.round.phase).toBe('Results')
  expect(world_test_look(w, 1).phase).toBe(3)
})

// The round.

test('world: start counts down, lines players up and opens the gate with them inside', () => {
  const w = World.new(7n, 0n)
  world_test_join(w, 1, 1)
  world_test_join(w, 2, 2)
  w.players[0]!.st.pos = w.map.spawns[3]!
  const maze = maze_ascii(w.map)
  const out = world_test_send(w, 2, [4])
  // Two players fit the maze that is there, so it stays.
  expect([world_test_kinds(out, 1), world_test_kinds(out, 2)]).toEqual(['E', 'E'])
  expect(maze_ascii(w.map)).toBe(maze)
  expect(dist(w.players[0]!.st.pos, w.map.spawns[0]!)).toBeLessThan(0.001)
  // Pressing it again does nothing.
  expect(world_test_send(w, 1, [4])).toEqual([])

  world_test_steps(w, 149)
  expect(w.round.phase).toBe('Countdown')
  expect(w.ent).toBeNull()
  expect(w.players[0]!.outcome).toBe('InLobby')
  expect(round_doors(w.round).gate).toBe(false)
  // The tick that opens the gate must not find the maze empty.
  const last = world_test_step(w)
  expect(w.round.phase).toBe('Round')
  expect(w.round.phase_ticks).toBe(0)
  expect(round_doors(w.round)).toEqual({ gate: true, exit: false })
  expect(w.ent).not.toBeNull()
  expect(w.players.map((p) => p.outcome)).toEqual(['Inside', 'Inside'])
  expect(world_test_kinds(last, 1)).not.toContain('F')
  world_test_step(w)
  expect(w.round.phase).toBe('Round')
  const s = world_test_look(w, 1)
  expect(s).toMatchObject({ phase: 2, time_left_s: 480, doors: 1, breakers: 0, needed: 3, hold: 0 })
  expect(s.players[0]!.flags & WORLD_ALIVE).not.toBe(0)
})

test('world: a countdown everyone has left ends in empty results and then the lobby', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  w.on_close(1)
  w.players[0]!.gone_ticks = 200
  // Someone else starts and leaves too, sooner than the countdown.
  world_test_join(w, 2, 2)
  request_start(w.round, world_lobby_count(w), [])
  w.on_close(2)
  w.players[1]!.gone_ticks = 200
  world_test_steps(w, 150)
  expect(w.players).toEqual([])
  expect(w.round.phase).toBe('Results')
  expect(w.ent).toBeNull()
  world_test_steps(w, 450)
  expect(w.round.phase).toBe('Lobby')
})

test('world: the entity spawn follows from the seed and the round', () => {
  const a = world_test_round(1)
  const b = world_test_round(1)
  expect(world_test_entity(a).rng).toEqual(world_test_entity(b).rng)
  expect(a.rounds).toBe(1)
  expect(world_derive(7n, 1n)).not.toBe(world_derive(7n, 2n))
  expect(world_derive(7n, 1n)).not.toBe(world_derive(8n, 1n))
})

// The ways out.

test("world: reaching the open exit ends the player's simulation and records the time", () => {
  const w = world_test_round(2)
  const p = w.players[0]!
  w.round.exit_open = true
  // 100.97 s left, of which only whole ones count.
  w.round.phase_ticks = ROUND_TICKS - 3029
  // Just short of the exit cell at r = 20.
  p.st.pos = spot(2.75, 9.96)
  world_test_send(w, 1, world_test_input(1, w.tick, 0, 127, 0, 0, 0))
  expect(world_test_events(world_test_step(w), 2)).toEqual([{ kind: 'Escaped', player: 0, seconds_left: 100 }])
  expect([p.outcome, p.seconds_left]).toEqual(['Escaped', 100])
  expect(world_seen(w).map((s) => s.id)).toEqual([1])

  const out_at = p.st.pos
  world_test_send(w, 1, world_test_input(2, w.tick, 0, 127, 0, 0, 0))
  const s = world_test_look(w, 1)
  expect(p.st.pos.z).toBe(out_at.z)
  expect(s.ack_seq).toBe(1)
  expect(s.players[0]!.flags).toBe(WORLD_ESCAPED | WORLD_CONNECTED)
})

test('world: a lone player who escapes ends the round with the score for it', () => {
  const w = world_test_round(1)
  w.round.exit_open = true
  w.players[0]!.st.pos = world_test_mid(5, 20)
  const out = world_test_step(w)
  expect(w.round.phase).toBe('Results')
  expect(world_test_results(out, 1)).toEqual({ rows: [{ id: 0, outcome: 2, seconds_left: 480 }], team_score: 580 })
})

test('world: a grab after the last escape catches, and the caught player is out', () => {
  const w = world_test_round(2)
  w.players[0]!.grabs = 2
  const prey_at = world_test_mid(5, 30)
  w.players[0]!.st.pos = prey_at
  world_test_hunter(w, spot(prey_at.x, prey_at.z - 0.8))
  const events: GameEvent[] = []
  for (let seq = 1; seq <= 12; seq++) {
    // The player keeps up with the server, looking at the newest tick.
    world_test_send(w, 1, world_test_input(seq, w.tick, 0, 0, 0, 0, 0))
    events.push(...world_test_events(world_test_step(w), 2))
  }
  expect(events).toEqual([{ kind: 'Caught', player: 0 }])
  expect([w.players[0]!.outcome, w.players[0]!.seconds_left]).toEqual(['Caught', 0])
  const s = world_test_look(w, 1)
  expect(s.players[0]!.flags).toBe(WORLD_CAUGHT | WORLD_CONNECTED)
  expect(s.ent_flags).toBe(3)
  expect(s.entity!.state).toBe(5)
  expect(w.round.phase).toBe('Round')
})

/** A view three ticks old, in which the entity is 3 m short of `prey_at`. */
function world_test_stale_view(w: World, prey_at: Vec2): number {
  const view = w.tick + 1 - 3
  history_record(w.hist, view, spot(prey_at.x, prey_at.z - 3), [])
  return view
}

test("world: no grab while the prey's own view has the entity 3 m away", () => {
  const w = world_test_round(2)
  w.players[0]!.grabs = 2
  const prey_at = world_test_mid(5, 30)
  w.players[0]!.st.pos = prey_at
  world_test_hunter(w, spot(prey_at.x, prey_at.z - 0.8))
  // Nine ticks bring the first report, which is refused.
  for (let seq = 1; seq <= 9; seq++) {
    const view = world_test_stale_view(w, prey_at)
    world_test_send(w, 1, world_test_input(seq, view, 0, 0, 0, 0, 0))
    expect(world_test_caught(world_test_events(world_test_step(w), 1))).toBe(0)
  }
  expect([w.doubted, w.doubts]).toEqual([0, 1])
  // Refused, the count starts again.
  expect(world_test_entity(w).state).toBe('Hunt')
  expect(world_test_entity(w).grab_ticks).toBeLessThan(ENTITY_GRAB_TICKS)
  // Once the view catches up, so does the entity.
  let caught = 0
  for (let seq = 10; seq <= 20; seq++) {
    world_test_send(w, 1, world_test_input(seq, w.tick, 0, 0, 0, 0, 0))
    caught += world_test_caught(world_test_events(world_test_step(w), 1))
  }
  expect(caught).toBe(1)
  expect(w.doubted).toBeNull()
})

test('world: a player looking three ticks back is grabbed as soon as one looking at now', () => {
  const w = world_test_round(2)
  const prey_at = world_test_mid(5, 30)
  w.players[0]!.grabs = 2
  w.players[0]!.st.pos = prey_at
  world_test_steps(w, 3)
  world_test_hunter(w, spot(prey_at.x, prey_at.z - 0.8))
  let ticks = 0
  while (w.players[0]!.outcome === 'Inside') {
    world_test_send(w, 1, world_test_input(ticks + 1, w.tick - 3, 0, 0, 0, 0, 0))
    world_test_step(w)
    ticks += 1
    expect(ticks).toBeLessThanOrEqual(30)
  }
  // Nine ticks in reach, with nothing refused.
  expect(ticks).toBe(9)
})

/**
 * Player 0 walks away from the entity claiming to see tick 0; returns the ticks until caught, 0 for not within 60. `hide`
 * makes the history they are judged by show the entity 3 m short of them.
 */
function world_test_ancient(hide: boolean): number {
  const w = world_test_round(2)
  const p = w.players[0]!
  const start = world_test_mid(5, 30)
  p.st.pos = start
  p.grabs = 2
  world_test_hunter(w, spot(start.x, start.z - 0.6))
  for (let tick = 1; tick <= 60; tick++) {
    if (hide) history_record(w.hist, w.tick + 1 - 9, spot(p.st.pos.x, p.st.pos.z - 3), [])
    world_test_send(w, 1, world_test_input(tick, 0, 0, 127, 0, 0, 0))
    world_test_step(w)
    if (p.outcome === 'Caught') {
      expect(p.st.pos.z).toBeGreaterThan(start.z)
      return tick
    }
  }
  return 0
}

test('world: claiming an ancient view does not get a walking player out of being grabbed', () => {
  const ticks = world_test_ancient(false)
  expect(ticks).toBeGreaterThanOrEqual(9)
  expect(ticks).toBeLessThanOrEqual(27)
  // Even if every history they are judged by clears them, the third report stands.
  expect(world_test_ancient(true)).toBe(27)
})

/** A round in which the entity hunts player 0, who has been refused one grab; the refusal is real, from `World.step`. */
function world_test_doubted(): World {
  const w = world_test_round(2)
  const prey_at = world_test_mid(5, 30)
  w.players[0]!.st.pos = prey_at
  world_test_hunter(w, spot(prey_at.x, prey_at.z - 0.8))
  for (let seq = 1; seq <= 9; seq++) {
    const view = world_test_stale_view(w, prey_at)
    world_test_send(w, 1, world_test_input(seq, view, 0, 0, 0, 0, 0))
    world_test_step(w)
  }
  expect([w.doubted, w.doubts]).toEqual([0, 1])
  return w
}

/** Somewhere the entity sees whichever way it faces, but cannot grab. */
function world_test_beside(w: World): Vec2 {
  const { pos } = world_test_entity(w)
  return spot(pos.x + 1.2, pos.z)
}

const world_test_prey = (w: World): number | null => world_test_entity(w).prey

test('world: refusals are forgotten when the entity turns to another prey and back', () => {
  const w = world_test_doubted()
  // Far beyond its sight.
  const away = world_test_mid(35, 79)
  for (const [near, far, id] of [[1, 0, 1], [0, 1, 0]] as const) {
    w.players[near]!.st.pos = world_test_beside(w)
    w.players[far]!.st.pos = away
    world_test_step(w)
    expect(world_test_prey(w)).toBe(id)
    expect([w.doubted, w.doubts]).toEqual([null, 0])
  }
})

test('world: refusals are forgotten when the hunt is lost and later resumed', () => {
  const w = world_test_doubted()
  for (const p of w.players) p.st.pos = world_test_mid(35, 79)
  world_test_steps(w, 60)
  expect(world_test_prey(w)).toBeNull()
  expect([w.doubted, w.doubts]).toEqual([null, 0])
  w.players[0]!.st.pos = world_test_beside(w)
  world_test_step(w)
  expect(world_test_prey(w)).toBe(0)
  expect(w.doubts).toBe(0)
})

test('world: refusals are counted per prey, and nobody out of reach is grabbed', () => {
  const w = world_test_round(2)
  world_test_steps(w, 2)
  w.players[0]!.st.pos = world_test_mid(5, 30)
  w.players[1]!.st.pos = world_test_mid(15, 30)
  const near0 = w.players[0]!.st.pos
  const far = spot(near0.x, near0.z - 3)
  history_record(w.hist, w.tick, far, [])
  for (let i = 0; i < 10; i++) expect(world_judge_grab(w, 0, far)).toBe(false)
  // Another prey starts from nothing, and so does the first one afterwards.
  expect(world_judge_grab(w, 1, w.players[1]!.st.pos)).toBe(false)
  expect([w.doubted, w.doubts]).toEqual([1, 1])
  expect(world_judge_grab(w, 0, near0)).toBe(false)
  expect(world_judge_grab(w, 0, near0)).toBe(false)
  expect(world_judge_grab(w, 0, near0)).toBe(true)
  expect(w.doubts).toBe(0)
  expect(world_judge_grab(w, 0, near0)).toBe(false)
})

/** Player 0 a step from the exit and one tick from being grabbed; whether they walk decides it. */
function world_test_photo_finish(walk: boolean): Outcome {
  const w = world_test_round(2)
  w.round.exit_open = true
  const prey_at = spot(2.75, 9.96)
  w.players[0]!.st.pos = prey_at
  w.players[0]!.grabs = 2
  world_test_hunter(w, spot(prey_at.x, prey_at.z - 0.7))
  const e = world_test_entity(w)
  history_record(w.hist, w.tick, e.pos, [])
  e.prey = 0
  e.last_seen = prey_at
  e.grab_ticks = ENTITY_GRAB_TICKS - 1
  world_test_send(w, 1, world_test_input(1, w.tick, 0, walk ? 127 : 0, 0, 0, 0))
  world_test_step(w)
  return w.players[0]!.outcome
}

test('world: a player who reaches the exit as the grab lands has escaped', () => {
  expect(world_test_photo_finish(false)).toBe('Caught')
  expect(world_test_photo_finish(true)).toBe('Escaped')
})

test('world: a player in the mall sees the entity only within 25 m, a spectator always', () => {
  const w = world_test_round(1)
  world_test_join(w, 2, 2)
  w.players[1]!.outcome = 'Spectating'
  w.players[0]!.st.pos = world_test_mid(5, 3)
  for (const [metres, visible] of [[30, false], [20, true], [25.5, false], [24.5, true]] as const) {
    w.ent = { ...entity_spawn(w.map, [], 7n, MAP_TEST_OPEN), pos: spot(2.75, 1.75 + metres) }
    const out = world_test_steps(w, 2)
    for (const s of world_test_snaps(out, 1)) expect(s.entity !== null).toBe(visible)
    for (const s of world_test_snaps(out, 2)) {
      expect(s.entity).not.toBeNull()
      expect(s.ent_flags).toBe(1)
    }
    expect([world_test_kinds(out, 1), world_test_kinds(out, 2)]).toEqual(['S', 'S'])
  }
})

// Coming back.

test('world: the same token within 299 ticks resumes the player', () => {
  const w = world_test_round(2)
  const p = w.players[0]!
  world_test_send(w, 1, world_test_input(900, w.tick, 0, 127, 0, 0, 0))
  world_test_step(w)
  const was = p.st.pos
  w.on_close(1)
  world_test_steps(w, 299)
  expect(p.outcome).toBe('Inside')
  expect(world_test_join(w, 7, 1)).toBe(0)
  expect(w.players.length).toBe(2)
  expect(w.players[0]).toBe(p)
  expect(p.st.pos).toEqual(was)
  expect(p.outcome).toBe('Inside')
  // A reloaded page numbers its inputs from 1 again.
  world_test_send(w, 7, world_test_input(1, w.tick, 0, 127, 0, 0, 0))
  expect(world_test_look(w, 7).ack_seq).toBe(1)
  expect(p.st.pos.z).toBeGreaterThan(was.z)
  // The old connection has no hold on the player.
  w.on_close(1)
  expect(p.conn).toBe(7)
})

test('world: after 301 ticks the place is gone, and the token only gets one to watch from', () => {
  const w = world_test_round(2)
  w.on_close(1)
  const out = world_test_steps(w, 301)
  expect(world_test_events(out, 2)).toEqual([])
  expect(world_test_rosters(out, 2)).toEqual([[{ id: 1, name: 'p2' }]])
  expect(w.players.length).toBe(1)

  expect(world_test_join(w, 7, 1)).toBe(0)
  expect(w.players[1]!.outcome).toBe('Spectating')
})

test('world: when everyone disconnects the round ends and the next hello finds a lobby', () => {
  const w = world_test_round(3)
  for (const conn of [1, 2, 3]) w.on_close(conn)
  world_test_steps(w, 299)
  expect(w.round.phase).toBe('Round')
  expect(w.players.length).toBe(3)
  world_test_steps(w, 2)
  expect(w.players).toEqual([])
  expect(w.round.phase).toBe('Results')
  expect(w.ent).toBeNull()
  world_test_steps(w, 450)
  expect(w.round.phase).toBe('Lobby')
  expect(world_test_join(w, 9, 9)).toBe(0)
  expect(w.players[0]!.outcome).toBe('InLobby')
  // And the game starts again.
  world_test_open(w)
  expect(w.rounds).toBe(2)
})

test('world: a disconnected player can still be caught', () => {
  const w = world_test_round(2)
  const prey_at = world_test_mid(5, 30)
  w.players[0]!.st.pos = prey_at
  w.on_close(1)
  world_test_hunter(w, spot(prey_at.x, prey_at.z - 0.8))
  expect(world_test_caught(world_test_events(world_test_steps(w, 60), 2))).toBe(1)
  expect(w.players[0]!.outcome).toBe('Caught')
})

// Results.

test("world: results list everyone with the team's score, then the lobby starts over", () => {
  const w = world_test_round(3)
  world_test_join(w, 4, 4)
  w.players[3]!.outcome = 'Spectating'
  w.round.exit_open = true
  // Player 1 gets out first, with 400 s left; player 0 with 90.
  w.round.phase_ticks = ROUND_TICKS - 400 * 30
  w.players[1]!.st.pos = world_test_mid(5, 20)
  world_test_step(w)
  w.round.phase_ticks = ROUND_TICKS - 90 * 30
  w.players[0]!.st.pos = world_test_mid(5, 20)
  world_test_step(w)
  expect(w.round.phase).toBe('Round')
  // Time runs out on player 2.
  w.round.phase_ticks = ROUND_TICKS - 1
  const out = world_test_step(w)
  expect(w.round.phase).toBe('Results')
  expect(w.ent).toBeNull()
  expect(world_test_caught(world_test_events(out, 1))).toBe(1)
  for (const conn of [1, 2, 3, 4]) {
    expect(world_test_results(out, conn)).toEqual({
      rows: [
        { id: 0, outcome: 2, seconds_left: 90 }, { id: 1, outcome: 2, seconds_left: 400 },
        { id: 2, outcome: 3, seconds_left: 0 }, { id: 3, outcome: 4, seconds_left: 0 },
      ],
      team_score: 290,
    })
  }
  const s = world_test_look(w, 1)
  expect([s.entity, s.time_left_s]).toEqual([null, 0])

  const back = world_test_steps(w, 448)
  expect(w.round.phase).toBe('Lobby')
  for (const [i, p] of w.players.entries()) {
    expect([p.outcome, p.seconds_left]).toEqual(['InLobby', 0])
    expect(dist(p.st.pos, w.map.spawns[i]!)).toBeLessThan(0.001)
  }
  expect(w.players.length).toBe(4)
  // Sized for the four there are now.
  expect(lifecycle_test_sizes(back, 4)).toEqual([104])
  expect(world_test_kinds(back, 4).endsWith(w.tick % 2 === 0 ? 'MS' : 'M')).toBe(true)
})

test('world: the lobby starts everyone rested and standing', () => {
  const w = world_test_round(1)
  const p = w.players[0]!
  Object.assign(p.st, { stamina: f(0.1), winded: true, crouched: true, sprinting: true })
  w.round.phase = 'Results'
  w.round.phase_ticks = RESULTS_TICKS - 1
  world_test_step(w)
  expect(w.round.phase).toBe('Lobby')
  expect(p.st).toMatchObject({ stamina: 1, winded: false, crouched: false, sprinting: false })
})

// Input allowance.

/** One lobby player on a floor 100 m long sends `each` inputs every tick for `ticks` ticks; returns how far they went. */
function world_test_walk(ticks: number, each: number, buttons: number): number {
  const w = world_test_on(world_test_map(40, 200, [[5, 3, 'P']]))
  world_test_join(w, 1, 1)
  const from = w.players[0]!.st.pos
  let seq = 0
  for (let t = 0; t < ticks; t++) {
    for (let k = 0; k < each; k++) {
      seq += 1
      world_test_send(w, 1, world_test_input(seq, w.tick, 0, 127, 0, 0, buttons))
    }
    world_test_step(w)
  }
  return dist(from, w.players[0]!.st.pos)
}

test('world: flooding inputs walks and sprints no faster than sending them honestly', () => {
  const walked = world_test_walk(300, 2, 0)
  expect(walked).toBeLessThanOrEqual(303 * WALK * DT + 0.001)
  expect(walked).toBeGreaterThanOrEqual(300 * WALK * DT - 0.001)
  // Long enough to run out of stamina and recover some.
  const ran = world_test_walk(300, 2, BTN_SPRINT)
  const honest = world_test_walk(300, 1, BTN_SPRINT)
  expect(ran).toBeLessThanOrEqual(303 * SPRINT * DT + 0.001)
  expect(ran).toBeLessThanOrEqual(honest + 3 * SPRINT * DT + 0.001)
  expect(ran).toBeGreaterThanOrEqual(honest - 0.001)
})

test('world: a client that stalls and then delivers the backlog catches up', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  const from = w.players[0]!.st.pos
  world_test_steps(w, 6)
  for (let seq = 1; seq <= 6; seq++) world_test_send(w, 1, world_test_input(seq, w.tick, 0, 127, 0, 0, 0))
  world_test_steps(w, 5)
  expect(w.players[0]!.last_seq).toBe(6)
  expect_near(dist(from, w.players[0]!.st.pos), 6 * WALK * DT)
})

/**
 * One player who sends an input a tick for 10 ticks, then nothing for `stall` ticks, then the late inputs at once, and an
 * input a tick again. From 30 ticks after the stall on, no tick may leave more than one input waiting.
 */
function world_test_stall(stall: number): void {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  const p = w.players[0]!
  let seq = 0
  const send = (): void => {
    seq += 1
    world_test_send(w, 1, world_test_input(seq, w.tick, 0, 127, 0, 0, 0))
  }
  for (let i = 0; i < 10; i++) {
    send()
    world_test_step(w)
    expect(p.queue.length).toBe(0)
  }
  world_test_steps(w, stall)
  for (let i = 0; i < stall; i++) send()
  for (let t = 0; t < 300; t++) {
    send()
    world_test_step(w)
    if (t >= 30) {
      expect(p.queue.length).toBeLessThanOrEqual(1)
      expect(seq - p.last_seq).toBeLessThanOrEqual(1)
    }
  }
  expect(world_test_look(w, 1).ack_seq).toBe(seq)
}

test('world: a 3-tick stall leaves no standing input delay', () => {
  world_test_stall(3)
})

test('world: a 9-tick stall leaves no standing input delay', () => {
  world_test_stall(9)
})

test('world: a 15-tick stall leaves no standing input delay', () => {
  world_test_stall(15)
})

test('world: no run of N ticks applies more than N + 3 inputs, whatever is sent', () => {
  const w = world_test_on(world_test_map(40, 200, [[5, 3, 'P']]))
  world_test_join(w, 1, 1)
  const rng = { v: 11n }
  let seq = 0
  let mode = 0
  // The most by which the inputs applied in a run of ticks ending now exceed its length.
  let surplus = 0
  let most = 0
  for (let t = 0; t < 1200; t++) {
    if (t % 8 === 0) mode = world_test_rand(rng, 4)
    // Silence, one a tick, a flood, or bursts.
    const count = mode === 0 ? 0 : mode === 1 ? 1 : mode === 2 ? 9 : world_test_rand(rng, 4)
    for (let k = 0; k < count; k++) {
      seq += 1
      world_test_send(w, 1, world_test_input(seq, w.tick, 0, 127, 0, 0, 0))
    }
    const from = w.players[0]!.st.pos.z
    world_test_step(w)
    const applied = Math.trunc((w.players[0]!.st.pos.z - from) / (WALK * DT) + 0.5)
    surplus = Math.max(surplus + applied - 1, 0)
    most = Math.max(most, surplus)
  }
  expect(most).toBeLessThanOrEqual(3)
  // It did get to spend what it had saved.
  expect(most).toBeGreaterThanOrEqual(2)
})

test('world: discarded inputs are acknowledged, move nobody and pass on their press for one tick', () => {
  const w = world_test_round(2)
  const p = w.players[0]!
  p.allowance = 0
  const from = p.st.pos
  const now = w.tick
  // Eight waiting and one to apply: 1 to 6 go, 7 is applied and 8 waits. Interact is down for 2 and 3 only; the
  // flashlight goes on at 5.
  for (let seq = 1; seq <= 8; seq++) {
    const buttons = seq === 2 || seq === 3 ? BTN_INTERACT : seq >= 5 ? BTN_FLASH : 0
    world_test_send(w, 1, world_test_input(seq, now - 8 + seq, 0, 127, 0, 0, buttons))
  }
  world_test_step(w)
  expect(p.hold).toBe(1)
  expect([p.last_seq, p.queue.length]).toEqual([7, 1])
  expect(p.last_view).toBe(now - 1)
  expect(p.st.flashlight).toBe(true)
  expect_near(dist(from, p.st.pos), WALK * DT)
  // One press, one tick.
  expect(world_test_look(w, 1).ack_seq).toBe(8)
  expect(p.hold).toBe(0)
})

test('world: a player with no input is not sprinting and makes no noise', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  world_test_send(w, 1, world_test_input(1, w.tick, 0, 127, 0, 0, 1))
  const noises: Noise[] = []
  world_move_players(w, noises)
  expect(noises.length).toBe(1)
  expect(w.players[0]!.st.sprinting).toBe(true)
  noises.length = 0
  world_move_players(w, noises)
  expect(noises).toEqual([])
  expect(w.players[0]!.st.sprinting).toBe(false)
  // And it is what others are told.
  world_test_send(w, 1, world_test_input(2, w.tick, 0, 127, 0, 0, 1))
  world_test_steps(w, 2)
  w.on_close(1)
  world_test_join(w, 2, 2)
  expect(world_test_look(w, 2).players[0]!.flags & 4).toBe(0)
})

// Finished players who drop off.

test('world: an escaped or caught player who is gone too long gives up their place, but not their row and points', () => {
  const w = world_test_round(3)
  w.round.exit_open = true
  w.players[0]!.st.pos = world_test_mid(5, 20)
  world_test_step(w)
  expect(w.players[0]!.outcome).toBe('Escaped')
  w.players[1]!.outcome = 'Caught'
  w.on_close(1)
  w.on_close(2)
  world_test_steps(w, 299)
  expect(w.players.length).toBe(3)
  // Up to then the token still brings them back.
  expect(world_test_join(w, 7, 1)).toBe(0)
  expect([w.players[0]!.outcome, w.players[0]!.seconds_left]).toEqual(['Escaped', 480])
  w.on_close(7)
  const gone = world_test_steps(w, 1)
  expect(w.players.map((p) => p.id)).toEqual([0, 2])
  expect(world_test_rosters(gone, 3).at(-1)!.length).toBe(2)
  world_test_steps(w, 299)
  expect(w.players.map((p) => p.id)).toEqual([2])

  w.round.phase_ticks = ROUND_TICKS - 1
  const r = world_test_results(world_test_step(w), 3)
  expect(r.rows.length).toBe(3)
  expect(r.team_score).toBe(580)
  expect(r.rows).toContainEqual({ id: 0, outcome: 2, seconds_left: 480 })
  expect(r.rows).toContainEqual({ id: 1, outcome: 3, seconds_left: 0 })
  expect(r.rows).toContainEqual({ id: 2, outcome: 3, seconds_left: 0 })
  world_test_steps(w, 450)
  expect(w.round.phase).toBe('Lobby')
  // The next round starts from nothing.
  world_test_open(w)
  w.round.phase_ticks = ROUND_TICKS - 1
  const next = world_test_results(world_test_step(w), 3)
  expect([next.rows.length, next.team_score]).toEqual([1, 0])
})

test('world: the places of those who finished and left are free to newcomers in the same round', () => {
  const w = world_test_round(4)
  w.round.exit_open = true
  for (let i = 0; i < 3; i++) w.players[i]!.st.pos = world_test_mid(5, 20)
  world_test_step(w)
  for (const conn of [1, 2, 3]) w.on_close(conn)
  world_test_steps(w, 299)
  expect(world_test_rejected(world_test_knock(w, 9, 9), 9)).toBe(1)
  world_test_step(w)
  for (let i = 0; i < 3; i++) expect(world_test_join(w, 10 + i, 10 + i)).toBe(i)
  expect(world_test_rejected(world_test_knock(w, 20, 20), 20)).toBe(1)
  // They only watch, and may leave and be replaced in turn without leaving a row.
  w.on_close(10)
  world_test_steps(w, 300)
  expect(world_test_join(w, 14, 14)).toBe(0)
  w.round.phase_ticks = ROUND_TICKS - 1
  const r = world_test_results(world_test_step(w), 4)
  expect([r.rows.length, r.team_score]).toEqual([7, 780])
  const row = (id: number, outcome: number, seconds_left: number): number =>
    r.rows.filter((x) => x.id === id && x.outcome === outcome && x.seconds_left === seconds_left).length
  for (const id of [0, 1, 2]) expect([row(id, 2, 480), row(id, 4, 0)]).toEqual([1, 1])
  expect(row(3, 3, 0)).toBe(1)
})

test('world: nobody loses or doubles a row by leaving during the results', () => {
  const w = world_test_round(2)
  w.round.phase_ticks = ROUND_TICKS - 1
  expect(world_test_results(world_test_step(w), 1).rows.length).toBe(2)
  w.on_close(2)
  world_test_steps(w, 300)
  expect([w.round.phase, w.players.length]).toEqual(['Results', 1])
  world_test_steps(w, 150)
  expect(w.round.phase).toBe('Lobby')
  expect(w.done).toEqual([])
})

// Wire values.

test("world: crouch, sprint and flashlight have the protocol's flag bits", () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  // Buttons: bit0 sprint, bit1 crouch, bit3 flashlight. Flags: 2 crouched, 4 sprinting, 8 flashlight, 64 connected.
  let seq = 0
  for (const [buttons, flags] of [[0, 64], [2, 66], [1, 68], [8, 72]] as const) {
    // An input in each of two ticks, so that the snapshot's tick had one applied.
    const seen: number[] = []
    for (let i = 0; i < 2; i++) {
      seq += 1
      world_test_send(w, 1, world_test_input(seq, w.tick, 0, 127, 0, 0, buttons))
      for (const s of world_test_snaps(world_test_step(w), 1)) seen.push(s.players[0]!.flags)
    }
    expect(seen).toEqual([flags])
  }
})

test('world: a player in their disconnect window still holds their place', () => {
  const w = world_test_new()
  for (let i = 0; i < 4; i++) world_test_join(w, i + 1, i + 1)
  w.on_close(2)
  world_test_steps(w, 100)
  expect(world_test_rejected(world_test_knock(w, 9, 9), 9)).toBe(1)
  expect(w.players.length).toBe(4)
})

// Names.

test('world: a name is stripped of what cannot be seen or turns the text about, and of needless spaces', () => {
  const cases = [
    ['asha', 'asha'], ['  asha ', 'asha'], ['a\u{0}s\u{202e}h\u{2066}a', 'asha'], ['\u{200f}asha\u{200e}', 'asha'],
    [' a\n\t b\u{a0}\u{3000}c ', 'a b c'], ['a \u{7} b', 'a b'], ['a\u{85}b\u{7f}', 'ab'],
    ['\u{feff}\u{200b}a\u{2060}\u{61c}', 'a'],
    ['', 'Player-3'], [' \u{0}\n', 'Player-3'], ['\u{202e}\u{2069}', 'Player-3'],
    // Those that join letters are part of how some names are written.
    ['\u{915}\u{94d}\u{200d}\u{937}', '\u{915}\u{94d}\u{200d}\u{937}'],
  ] as const
  expect(cases.length).toBe(12)
  for (const [sent, kept] of cases) expect(session_name(sent, 2)).toBe(kept)
})

test('world: a name is cut by characters, never through one, and has no space left at its end', () => {
  expect(session_name('0123456789abcdefg', 0)).toBe('0123456789abcdef')
  expect(session_name('é'.repeat(18), 0)).toBe('é'.repeat(16))
  expect(session_name('0123456789abcde fg', 0)).toBe('0123456789abcde')
})

test('world: everyone is told the clean name, on joining and on coming back', () => {
  const w = world_test_new()
  world_test_join(w, 1, 1)
  w.on_open(2)
  const out = world_test_send(w, 2, world_test_hello(SESSION_VERSION, 2, '\u{202e} \n'))
  expect(world_test_rosters(out, 1).at(-1)![1]!.name).toBe('Player-2')
  w.on_open(3)
  const back = world_test_send(w, 3, world_test_hello(SESSION_VERSION, 2, 'b\u{0}o\n'))
  expect(world_test_rosters(back, 1).at(-1)![1]!.name).toBe('bo')
})
