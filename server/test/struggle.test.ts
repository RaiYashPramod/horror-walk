// Being held and tearing loose, as the network sees it.
import { expect, test } from 'vitest'
import { BTN_CROUCH, BTN_FLASH, BTN_INTERACT, BTN_SPRINT, BTN_STRUGGLE, type Snapshot } from '../src/codec.ts'
import { ENTITY_STUN_TICKS } from '../src/entity.ts'
import { RESULTS_TICKS, ROUND_TICKS } from '../src/round.ts'
import { STRUGGLE_IMMUNE_TICKS, STRUGGLE_TICKS, struggle_new, struggle_press, struggle_step } from '../src/struggle.ts'
import { WORLD_CAUGHT, WORLD_HELD, type Player, type World } from '../src/world.ts'
import { at as spot } from './helpers.ts'
import {
  some, world_test_entity, world_test_events, world_test_hunter, world_test_input, world_test_join, world_test_look,
  world_test_mid, world_test_round, world_test_send, world_test_snaps, world_test_step, world_test_steps,
} from './world_helpers.ts'

const HERE = world_test_mid(5, 30)

/** Player 0 of `players`, just grabbed for the `grab`th time; the others are far off. */
function held(grab = 1, players = 2): { w: World; p: Player } {
  const w = world_test_round(players)
  const p = w.players[0]!
  for (const q of w.players) q.st.pos = world_test_mid(35, 5)
  p.st.pos = HERE
  p.grabs = grab - 1
  seize(w)
  return { w, p }
}

function seize(w: World): void {
  const p = w.players[0]!
  world_test_hunter(w, spot(HERE.x, HERE.z - 0.8))
  for (let i = 0; i < 40 && p.held === null && p.outcome === 'Inside'; i++) {
    p.last_view = w.tick
    world_test_step(w)
  }
}

let seq = 1000
/** One input from player 0, and one tick. */
function tick(w: World, buttons = 0, mz = 0): ReturnType<typeof world_test_step> {
  world_test_send(w, 1, world_test_input(++seq, w.tick, 0, mz, 0, 0, buttons))
  return world_test_step(w)
}

/** Presses `times`, once in three ticks: ten a second. Returns the ticks that took. */
function mash(w: World, times: number): number {
  const from = w.tick
  for (let i = 0; i < times && w.players[0]!.held !== null; i++) {
    tick(w, BTN_STRUGGLE)
    if (w.players[0]!.held !== null) tick(w)
    if (w.players[0]!.held !== null) tick(w)
  }
  return w.tick - from
}

const me = (s: Snapshot) => s.players[0]!

test('struggle: the first grab takes 14 presses, the second 22, and from the third there is none', () => {
  expect([1, 2, 3, 4].map((n) => struggle_new(n)?.need ?? null)).toEqual([14, 22, null, null])
  for (const [grab, need] of [[1, 14], [2, 22]] as const) {
    const { w, p } = held(grab)
    expect([p.grabs, p.outcome, p.held!.need, p.held!.left]).toEqual([grab, 'Inside', need, STRUGGLE_TICKS])
    mash(w, need - 1)
    expect(p.held!.presses).toBe(need - 1)
    tick(w, BTN_STRUGGLE)
    expect([p.held, p.outcome, world_test_entity(w).state]).toEqual([null, 'Inside', 'Stunned'])
  }
  const { p } = held(3)
  expect([p.grabs, p.held, p.outcome]).toEqual([3, null, 'Caught'])
})

test('struggle: without enough presses it ends after 120 ticks, as any catch does', () => {
  const { w, p } = held()
  for (let i = 0; i < STRUGGLE_TICKS - 1; i++) {
    expect(world_test_events(tick(w), 2)).toEqual([])
    expect(p.outcome).toBe('Inside')
  }
  expect(world_test_events(tick(w), 2)).toEqual([{ kind: 'Caught', player: 0 }])
  expect([p.held, world_test_entity(w).state]).toEqual([null, 'Feeding'])
  const s = world_test_look(w, 2)
  expect([me(s).flags & WORLD_CAUGHT, me(s).flags & WORLD_HELD]).toEqual([WORLD_CAUGHT, 0])
  expect([me(s).struggle, me(s).struggle_left]).toEqual([0, 0])
})

test('struggle: the last press may come in the last tick', () => {
  const { w, p } = held()
  mash(w, 13)
  while (p.held!.left > 1) tick(w)
  tick(w, BTN_STRUGGLE)
  expect([p.held, p.outcome]).toEqual([null, 'Inside'])
})

test('struggle: a button kept down is one press, and one down from before is none', () => {
  const { w, p } = held()
  for (let i = 0; i < 60; i++) tick(w, BTN_STRUGGLE)
  expect(p.held!.presses).toBe(1)
  const w2 = world_test_round(1)
  const q = w2.players[0]!
  q.st.pos = HERE
  world_test_hunter(w2, spot(HERE.x, HERE.z - 0.8))
  while (q.held === null) tick(w2, BTN_STRUGGLE)
  for (let i = 0; i < 30; i++) tick(w2, BTN_STRUGGLE)
  expect(q.held!.presses).toBe(0)
})

test('struggle: no 30 ticks count more than 12 presses, however many are sent', () => {
  const s = some(struggle_new(1))
  s.need = 1000
  s.left = 1000
  const at: number[] = []
  for (let t = 0; t < 300; t++) {
    for (let k = 0; k < 4; k++) {
      const before = s.presses
      struggle_press(s, t)
      if (s.presses > before) at.push(t)
    }
    struggle_step(s)
  }
  for (const from of at) expect(at.filter((t) => t >= from && t < from + 30).length).toBeLessThanOrEqual(12)
  expect(at.length).toBe(120)

  // And by way of the network, eight inputs a tick, the button up and down.
  const { w, p } = held()
  let ticks = 0
  while (p.held !== null) {
    for (let k = 0; k < 8; k++) {
      world_test_send(w, 1, world_test_input(++seq, w.tick, 0, 0, 0, 0, k % 2 ? BTN_STRUGGLE : 0))
    }
    world_test_step(w)
    ticks += 1
    expect(p.held === null || p.held.presses <= 12 * Math.ceil(ticks / 30)).toBe(true)
  }
  expect(ticks).toBeGreaterThan(30)
})

test('struggle: presses that arrive late, all at once, still count', () => {
  const { w, p } = held()
  world_test_steps(w, 10)
  for (let k = 0; k < 8; k++) world_test_send(w, 1, world_test_input(++seq, w.tick, 0, 0, 0, 0, k % 2 ? BTN_STRUGGLE : 0))
  world_test_steps(w, 8)
  expect(p.held!.presses).toBe(4)
})

test('struggle: neither presses while free nor inputs sent before count', () => {
  const w = world_test_round(1)
  const p = w.players[0]!
  p.st.pos = world_test_mid(5, 30)
  for (let i = 0; i < 41; i++) tick(w, i % 2 ? BTN_STRUGGLE : 0)
  seize(w)
  expect(p.held!.presses).toBe(0)
  // One number used twice is one input.
  const again = world_test_input(++seq, w.tick, 0, 0, 0, 0, BTN_STRUGGLE)
  for (let i = 0; i < 10; i++) {
    world_test_send(w, 1, again)
    world_test_step(w)
  }
  expect(p.held!.presses).toBe(1)
})

test('struggle: another player’s presses do nothing for whoever is held', () => {
  const { w, p } = held()
  for (let i = 0; i < 60; i++) {
    world_test_send(w, 2, world_test_input(++seq, w.tick, 0, 0, 0, 0, i % 2 ? BTN_STRUGGLE : 0))
    world_test_step(w)
  }
  expect(p.held!.presses).toBe(0)
  expect(w.players[1]!.held).toBeNull()
})

test('struggle: whoever is held stays where they are, makes no noise and works no breaker; so does the entity', () => {
  const { w, p } = held()
  const from = [p.st.pos, world_test_entity(w).pos]
  p.st.pos = world_test_mid(6, 4)
  for (let i = 0; i < 60; i++) {
    tick(w, BTN_SPRINT | BTN_CROUCH | BTN_INTERACT | BTN_FLASH, 127)
    expect([p.hold, p.st.sprinting, p.st.crouched, p.st.flashlight]).toEqual([0, false, false, true])
  }
  expect(p.st.pos).toEqual(world_test_mid(6, 4))
  expect(world_test_entity(w).pos).toEqual(from[1])
  expect(w.round.thrown).toBe(0)
})

test('struggle: free, they have stamina, 60 ticks in which nothing grabs them, and an entity that stands stunned for 120', () => {
  const { w, p } = held()
  p.st.stamina = 0
  p.st.winded = true
  const e = world_test_entity(w)
  const { pos } = e
  mash(w, 14)
  expect(p.held).toBeNull()
  expect(p.st.stamina).toBeGreaterThanOrEqual(0.5)
  expect(p.st.winded).toBe(false)
  expect(p.immune).toBeGreaterThan(STRUGGLE_IMMUNE_TICKS - 3)
  while (e.state === 'Stunned') {
    expect(e.pos).toEqual(pos)
    world_test_step(w)
  }
  expect(['Search', 'Hunt']).toContain(e.state)
  expect(e.last_seen).toEqual(pos)
  expect(ENTITY_STUN_TICKS).toBeGreaterThan(STRUGGLE_IMMUNE_TICKS)
})

test('struggle: a grab in the 60 ticks after does not land, and one after them does', () => {
  const { w, p } = held()
  p.held = null
  p.immune = STRUGGLE_IMMUNE_TICKS
  world_test_hunter(w, spot(HERE.x, HERE.z - 0.8))
  let ticks = 0
  while (p.held === null) {
    p.last_view = w.tick
    world_test_step(w)
    ticks += 1
  }
  expect(ticks).toBeGreaterThanOrEqual(STRUGGLE_IMMUNE_TICKS)
  expect(ticks).toBeLessThan(STRUGGLE_IMMUNE_TICKS + 10)
  expect(p.grabs).toBe(2)
})

test('struggle: whoever loses their connection is caught, and so is one who has none when grabbed', () => {
  const { w, p } = held()
  mash(w, 3)
  w.on_close(1)
  expect(world_test_events(world_test_step(w), 2)).toEqual([{ kind: 'Caught', player: 0 }])
  expect([p.outcome, p.held]).toEqual(['Caught', null])

  const gone = world_test_round(2)
  gone.on_close(1)
  gone.players[0]!.st.pos = HERE
  seize(gone)
  expect([gone.players[0]!.outcome, gone.players[0]!.held]).toEqual(['Caught', null])
})

test('struggle: taking the player over on another connection lets it go on', () => {
  const { w, p } = held()
  mash(w, 5)
  world_test_join(w, 9, 1)
  world_test_step(w)
  expect(p.held!.presses).toBe(5)
  world_test_send(w, 9, world_test_input(1, w.tick, 0, 0, 0, 0, BTN_STRUGGLE))
  world_test_step(w)
  expect(p.held!.presses).toBe(6)
})

test('struggle: everybody is told who is held, how far they are and how long they have', () => {
  const { w } = held()
  mash(w, 7)
  const snaps = world_test_steps(w, 2)
  for (const conn of [1, 2]) {
    const s = world_test_snaps(snaps, conn).at(-1)!
    expect(me(s).flags & WORLD_HELD).toBe(WORLD_HELD)
    expect([me(s).grabs, me(s).struggle, s.players[1]!.grabs, s.players[1]!.flags & WORLD_HELD]).toEqual([1, 127, 0, 0])
    expect(me(s).struggle_left).toBeLessThan(STRUGGLE_TICKS - 20)
    expect(me(s).struggle_left).toBeGreaterThan(STRUGGLE_TICKS - 26)
  }
  const near = world_test_snaps(snaps, 1).at(-1)!
  expect(near.entity!.state).toBe(7)
})

test('struggle: time running out catches them too, and the next round starts from nothing', () => {
  const { w, p } = held()
  w.round.phase_ticks = ROUND_TICKS - 1
  expect(world_test_events(world_test_step(w), 2)).toContainEqual({ kind: 'Caught', player: 0 })
  expect(p.held).toBeNull()
  world_test_steps(w, RESULTS_TICKS)
  expect(w.round.phase).toBe('Lobby')
  expect([p.grabs, p.held, p.immune]).toEqual([0, null, 0])
})
