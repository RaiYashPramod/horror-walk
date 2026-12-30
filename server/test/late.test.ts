// Coming into a round that is already on.
import { expect, test } from 'vitest'
import { dist } from '../src/map.ts'
import { ROUND_TICKS } from '../src/round.ts'
import { WORLD_ALIVE, WORLD_ARRIVED_IMMUNE, WORLD_ARRIVING_TICKS, World } from '../src/world.ts'
import { at as spot } from './helpers.ts'
import {
  world_test_closed, world_test_events, world_test_hunter, world_test_input, world_test_join, world_test_kinds, world_test_knock,
  world_test_look, world_test_mid, world_test_rejected, world_test_round, world_test_send, world_test_step, world_test_steps,
} from './world_helpers.ts'

const outcomes = (w: World): string[] => w.players.map((p) => p.outcome)

test('late: the 2nd, 3rd and 4th come in alive on spawns of their own, and the 5th is refused', () => {
  const w = world_test_round(1)
  world_test_steps(w, 900)
  const { map } = w
  const { needed } = w.round
  for (const n of [2, 3, 4]) {
    const out = world_test_knock(w, n, n)
    // Greeted as anybody is, and then everybody hears of it.
    expect(world_test_kinds(out, n)).toBe('WRME')
    for (const conn of [1, n]) expect(world_test_events(out, conn)).toEqual([{ kind: 'Joined', player: n - 1 }])
    const p = w.players[n - 1]!
    expect([p.outcome, p.grabs, p.held, p.st.stamina, p.arriving]).toEqual(['Inside', 0, null, 1, WORLD_ARRIVING_TICKS])
    expect(w.map.spawns).toContainEqual(p.st.pos)
    for (const q of w.players) if (q !== p) expect(dist(q.st.pos, p.st.pos)).toBeGreaterThan(0.6)
    const s = world_test_look(w, n)
    expect([s.phase, s.doors, s.needed, s.players[n - 1]!.flags & WORLD_ALIVE]).toEqual([2, 1, needed, WORLD_ALIVE])
    expect(s.time_left_s).toBe(Math.ceil((ROUND_TICKS - w.round.phase_ticks) / 30))
  }
  const fifth = world_test_knock(w, 5, 5)
  expect([world_test_rejected(fifth, 5), world_test_closed(fifth, 5)]).toEqual([1, 1000])
  // Neither the maze nor what there is to do has changed for those who were there.
  expect([w.map, w.round.needed]).toEqual([map, 2])
})

test('late: they are told of breakers thrown, lights gone and an open exit, and walk at once', () => {
  const w = world_test_round(1)
  Object.assign(w.round, { thrown: 0b101, exit_open: true, light_stage: 1 })
  world_test_join(w, 2, 2)
  const s = world_test_look(w, 2)
  expect([s.breakers, s.doors, s.light_stage]).toEqual([0b101, 3, 1])
  const from = w.players[1]!.st.pos
  for (let seq = 1; seq <= 30; seq++) {
    world_test_send(w, 2, world_test_input(seq, w.tick, 0, 127, 0, 0, 0))
    world_test_step(w)
  }
  expect(dist(from, w.players[1]!.st.pos)).toBeCloseTo(2.2, 2)
})

/** A round with somebody new in it on connection 2, and the entity beside them. Player 0 is out of sight. */
function beset(): World {
  const w = world_test_round(1)
  w.players[0]!.st.pos = world_test_mid(35, 75)
  world_test_join(w, 2, 2)
  const { pos } = w.players[1]!.st
  world_test_hunter(w, spot(pos.x, pos.z + 0.8))
  return w
}

/** Ticks until player 1 is held, `each` being what they send in every tick; 1000 for not within that. */
function until_held(w: World, each: (tick: number) => Uint8Array | null): number {
  const p = w.players[1]!
  for (let t = 1; t < 1000; t++) {
    const inp = each(t)
    if (inp !== null) world_test_send(w, 2, inp)
    world_test_step(w)
    p.last_view = w.tick
    if (p.held !== null) return t
  }
  return 1000
}

const idle = (w: World, t: number, buttons = 0): Uint8Array => world_test_input(t, w.tick, 0, 0, 0, 0, buttons)

test('late: nothing takes hold of them until 90 ticks after they first do anything', () => {
  for (const first of [1, 200, 599]) {
    const w = beset()
    // A page that is still showing its warning sends inputs as well, in which nothing happens.
    const ticks = until_held(w, (t) => idle(w, t, t === first ? 8 : 0)) - first
    expect(ticks).toBeGreaterThanOrEqual(WORLD_ARRIVED_IMMUNE)
    expect(ticks).toBeLessThanOrEqual(WORLD_ARRIVED_IMMUNE + 9)
  }
})

test('late: whoever never does anything can be taken after 600 ticks, whether they send inputs or none', () => {
  for (const sends of [true, false]) {
    const w = beset()
    const ticks = until_held(w, (t) => (sends ? idle(w, t) : null))
    expect(ticks).toBeGreaterThan(WORLD_ARRIVING_TICKS)
    expect(ticks).toBeLessThanOrEqual(WORLD_ARRIVING_TICKS + 9)
  }
})

test('late: in the lobby from the start it is the same, but not for whoever has walked about there', () => {
  const w = World.new(7n, 0n)
  for (const n of [1, 2]) world_test_join(w, n, n)
  world_test_send(w, 1, world_test_input(1, 0, 0, 127, 0, 0, 0))
  world_test_step(w)
  world_test_send(w, 1, [4])
  world_test_steps(w, 150)
  expect(w.round.phase).toBe('Round')
  expect(w.players.map((p) => [p.arrived, p.arriving > 500, p.immune])).toEqual([[true, false, 0], [false, true, 0]])
})

test('late: the entity goes for somebody it can take before somebody it cannot', () => {
  const w = beset()
  const { pos } = w.ent!
  w.players[0]!.st.pos = spot(pos.x + 1.2, pos.z)
  world_test_step(w)
  expect(w.ent!.prey).toBe(0)
  w.players[0]!.st.pos = world_test_mid(35, 75)
  world_test_step(w)
  expect(w.ent!.prey).toBe(1)
})

test('late: a new tab of a browser is a new life only while nobody from it has been caught or has left', () => {
  const w = world_test_round(1)
  // Two tabs side by side, both playing.
  world_test_join(w, 2, 2, 50)
  world_test_join(w, 3, 3, 50)
  expect(outcomes(w)).toEqual(['Inside', 'Inside', 'Inside'])
  w.players[1]!.outcome = 'Caught'
  world_test_join(w, 4, 4, 50)
  expect(outcomes(w)).toEqual(['Inside', 'Caught', 'Inside', 'Spectating'])
  // The other of the two plays on, and the caught one's place being given up changes nothing.
  for (const conn of [2, 4]) w.on_close(conn)
  world_test_steps(w, 301)
  world_test_join(w, 5, 5, 50)
  expect(outcomes(w)).toEqual(['Inside', 'Inside', 'Spectating'])
  // Another browser is another player.
  world_test_join(w, 6, 6, 60)
  expect(outcomes(w)[3]).toBe('Inside')
})

test('late: closing the tab alive and opening another gives no second body, neither at once nor later', () => {
  const w = world_test_round(1)
  world_test_join(w, 2, 2, 50)
  w.on_close(2)
  world_test_join(w, 3, 3, 50)
  expect(outcomes(w)).toEqual(['Inside', 'Inside', 'Spectating'])
  // The tab itself, reloaded, is still who it was.
  world_test_join(w, 4, 2, 50)
  expect(w.players[1]!.conn).toBe(4)
})

test('late: whoever was caught does not come back alive, neither at once nor once their place is gone', () => {
  const w = world_test_round(2)
  w.players[0]!.outcome = 'Caught'
  world_test_join(w, 7, 1)
  expect(outcomes(w)).toEqual(['Caught', 'Inside'])
  w.on_close(7)
  world_test_steps(w, 301)
  expect(outcomes(w)).toEqual(['Inside'])
  const back = world_test_knock(w, 8, 1)
  expect(world_test_events(back, 2)).toEqual([])
  expect(outcomes(w)).toEqual(['Inside', 'Spectating'])
  // Nor the second time round.
  w.on_close(8)
  world_test_steps(w, 301)
  world_test_join(w, 9, 1)
  expect(outcomes(w)).toEqual(['Inside', 'Spectating'])
  // The next round is open to them.
  w.round.phase_ticks = ROUND_TICKS - 1
  world_test_steps(w, 451)
  expect([w.round.phase, outcomes(w), w.spent]).toEqual(['Lobby', ['InLobby', 'InLobby'], []])
})

test('late: whoever left alive for too long has had their life in this round, too', () => {
  const w = world_test_round(2)
  w.on_close(1)
  world_test_steps(w, 301)
  world_test_join(w, 7, 1)
  expect(outcomes(w)).toEqual(['Inside', 'Spectating'])
})

test('late: once somebody is out, or the round is over, they wait for the next', () => {
  const w = world_test_round(2)
  w.round.exit_open = true
  w.players[0]!.st.pos = world_test_mid(5, 20)
  world_test_step(w)
  expect(outcomes(w)).toEqual(['Escaped', 'Inside'])
  world_test_join(w, 3, 3)
  expect(outcomes(w)[2]).toBe('Spectating')
  // Also when the one who got out has left since.
  w.on_close(1)
  world_test_steps(w, 301)
  world_test_join(w, 4, 4)
  expect(outcomes(w)).toEqual(['Inside', 'Spectating', 'Spectating'])

  const over = world_test_round(1)
  over.round.phase_ticks = ROUND_TICKS - 1
  world_test_step(over)
  world_test_join(over, 2, 2)
  expect([over.round.phase, outcomes(over)]).toEqual(['Results', ['Caught', 'Spectating']])
})

test('late: the next round is made for those there are then', () => {
  const w = World.new(7n, 0n)
  world_test_join(w, 1, 1)
  world_test_send(w, 1, [4])
  world_test_steps(w, 150)
  expect([w.map.w, w.round.needed]).toEqual([72, 2])
  world_test_join(w, 2, 2)
  expect([w.map.w, w.round.needed]).toEqual([72, 2])
  w.round.phase_ticks = ROUND_TICKS - 1
  world_test_steps(w, 451)
  expect(w.map.w).toBe(88)
  world_test_send(w, 1, [4])
  expect(w.round.needed).toBe(3)
})
