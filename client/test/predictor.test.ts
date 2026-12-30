import maze11 from '@shared/map/maze-11.json'
import { describe, expect, it } from 'vitest'
import { PF_ALIVE, PF_CONNECTED, PF_SPRINTING, type Snapshot } from '../src/net/codec'
import { Predictor } from '../src/net/predictor'
import { MallMap } from '../src/sim/map'
import { moveStep } from '../src/sim/move'
import { BTN_SPRINT, RADIUS, type Input, type PlayerState, type Vec2 } from '../src/sim/types'
import { FakeNet, FRAME_MS, ME, OPEN, playerSnap, room, standing, wanderer, type NetOptions } from './fakeNet'

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z)
const idle = (seq: number): Input => ({ seq, viewTick: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 })
const forward = (seq: number): Input => ({ ...idle(seq), mz: 127 })
const sprint = (seq: number): Input => ({ ...forward(seq), buttons: BTN_SPRINT })

/** The online loop in miniature: 60 fps frames, 30 Hz steps, reconcile on every newer snapshot. */
class Client {
  readonly net: FakeNet
  readonly predictor: Predictor
  readonly predicted = new Map<number, PlayerState>()
  /** Distance moved on screen by each frame. */
  readonly jumps: number[] = []
  /** Times and sizes of the corrections of 2 cm or more. */
  readonly corrections: { at: number; by: number }[] = []
  state: PlayerState
  visual: Vec2
  maxPending = 0
  seq = 0
  /** As the newest snapshot has them. */
  private doors = OPEN
  private frame = 0
  private newest = 0

  constructor(map: MallMap, spawn: PlayerState, o: NetOptions, public input: (seq: number) => Input) {
    this.net = new FakeNet(map, spawn, o)
    this.predictor = new Predictor(map)
    this.predictor.reset(spawn, OPEN)
    this.state = spawn
    this.visual = { ...spawn.pos }
    this.net.onSnapshot = (s) => this.onSnapshot(s)
  }

  frames(n: number): void {
    for (let i = 0; i < n; i++) {
      this.net.clock.advanceTo(this.frame * FRAME_MS)
      const half = this.frame++ % 2
      if (half === 0) {
        const inp = this.input(++this.seq)
        this.state = this.predictor.step(inp, this.doors)
        this.predicted.set(inp.seq, this.state)
        this.net.sendInput(inp)
        this.maxPending = Math.max(this.maxPending, this.predictor.pending)
      }
      const at = this.predictor.renderPos(half / 2)
      this.jumps.push(dist(at, this.visual))
      this.visual = { x: at.x, z: at.z }
    }
  }

  /** Stands still until every input is acknowledged. */
  settle(): void {
    this.input = idle
    this.frames(120)
  }

  /** The predicted position without smoothing, which the predictor keeps private. */
  private simulated(): Vec2 {
    return (this.predictor as unknown as { current: PlayerState }).current.pos
  }

  private onSnapshot(s: Snapshot): void {
    if (s.tick <= this.newest) return
    this.newest = s.tick
    const before = this.simulated()
    this.doors = s.doors
    this.predictor.reconcile(s.players.find((p) => p.id === ME)!, s.stamina, s.ackSeq, s.doors)
    const by = dist(this.simulated(), before)
    if (by >= 0.02) this.corrections.push({ at: this.net.clock.now, by })
  }
}

const mall = MallMap.parse(maze11)
const mallSpawn = standing(mall.spawns[0]!.x, mall.spawns[0]!.z)
const maxOf = (v: number[]) => v.reduce((a, b) => Math.max(a, b), 0)

describe('Predictor on a clean link', () => {
  it('agrees with the server on every step and never shows an offset', () => {
    const c = new Client(mall, mallSpawn, { latencyMs: 50 }, wanderer(3))
    for (let i = 0; i < 300; i++) {
      c.frames(2)
      const at = c.predictor.renderPos(1)
      expect(dist(at, c.state.pos)).toBe(0)
    }
    c.settle()
    for (let seq = 1; seq <= 300; seq++) expect(dist(c.predicted.get(seq)!.pos, c.net.server.applied.get(seq)!.pos)).toBeLessThan(0.01)
    expect(dist(c.predicted.get(300)!.pos, mallSpawn.pos)).toBeGreaterThan(0.5)
  })

  it('stays exactly on the server through a full sprint, winded and recovery cycle', () => {
    // A circle, so the wall never hides a wrong speed.
    const c = new Client(room(20), standing(10, 10), { latencyMs: 150, jitterMs: 40 }, (seq) => ({ ...sprint(seq), yaw: (seq * 900) & 0xffff }))
    c.frames(60 * 15)
    let windedSteps = 0
    for (const [seq, server] of c.net.server.applied) {
      expect(c.predicted.get(seq)).toEqual(server)
      if (server.winded) windedSteps++
    }
    expect(windedSteps).toBeGreaterThan(50)
    expect(maxOf(c.jumps)).toBeLessThan(0.08)
  })
})

describe('Predictor on a bad link', () => {
  it('moves smoothly and ends on the server with 150 ms latency, ±40 ms jitter and 5 % late snapshots', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const c = new Client(mall, mallSpawn, { latencyMs: 150, jitterMs: 40, lateChance: 0.05, seed }, wanderer(seed))
      c.frames(60 * 20)
      expect(maxOf(c.jumps)).toBeLessThan(0.15)
      c.settle()
      expect(dist(c.visual, c.net.server.me.pos)).toBeLessThan(0.05)
      expect(c.predictor.pending).toBeLessThan(20)
    }
  })

  it.each([2000, 5000])('caps pending at 60 through a %i ms stall and recovers with at most one snap', (stallMs) => {
    let snapped = 0
    for (let seed = 1; seed <= 40; seed++) {
      const c = new Client(mall, mallSpawn, { latencyMs: 150, jitterMs: 40, lateChance: 0.05, seed }, wanderer(seed))
      c.net.stall(3000, stallMs)
      c.frames((60 * (stallMs + 6000)) / 1000)
      const snaps = c.jumps.filter((d) => d > 1).length
      expect(snaps).toBeLessThanOrEqual(1)
      snapped += snaps
      expect(c.maxPending).toBe(60)
      c.settle()
      expect(dist(c.visual, c.net.server.me.pos)).toBeLessThan(0.05)
    }
    // The server keeps only 8 of the queued inputs, so many of these runs must really have snapped.
    expect(snapped).toBeGreaterThan(10)
  })

  it('never runs further ahead than its 60 pending inputs for long when the server stops applying them', () => {
    const p = new Predictor(room(60))
    p.reset(standing(30, 2), OPEN)
    for (let seq = 1; seq <= 400; seq++) {
      p.step(forward(seq), OPEN)
      if (seq % 2 === 0) p.reconcile(playerSnap(ME, 30, 2), 1, 0, OPEN)
      // 60 steps of lead, plus 1 s of waiting for the acknowledgement, plus one step.
      expect(p.renderPos(1).z - 2).toBeLessThan((2.2 * (60 + 30 + 3)) / 30)
    }
    expect(p.renderPos(1).z - 2).toBeLessThan((2.2 * 64) / 30)
  })
})

describe('Predictor after losing the exact position', () => {
  /** Moves the server's player 4 cm in the first free direction. */
  function nudge(c: Client, map: MallMap) {
    const { pos } = c.net.server.me
    const free = ([[0.04, 0], [-0.04, 0], [0, 0.04], [0, -0.04]] as const)
      .find(([x, z]) => !map.circleBlocked({ x: pos.x + x, z: pos.z + z }, RADIUS, OPEN))!
    c.net.server.shove(free[0], free[1])
  }

  it.each([39.194, 39.196])('runs along a wall that rounding puts it into (x = %d)', (x) => {
    const c = new Client(room(40), standing(x, 2), { latencyMs: 150 }, sprint)
    c.frames(60 * 5)
    for (const [seq, server] of c.net.server.applied) expect(dist(c.predicted.get(seq)!.pos, server.pos)).toBeLessThan(0.05)
    expect(c.corrections).toEqual([])
  })

  it('is not stuck by a reset to a rounded position', () => {
    const p = new Predictor(room(40))
    p.reset(standing(39.2, 2), OPEN) // the wall is touched at 39.2 exactly, and f32 rounds that up
    for (let seq = 1; seq <= 30; seq++) p.step(forward(seq), OPEN)
    expect(p.renderPos(1).z).toBeCloseTo(4.2, 2)
  })

  it.each([false, true])('stays smooth for 20 s after a 4 cm shove (late snapshots in order: %s)', (lateInOrder) => {
    let corrected = 0
    for (let seed = 1; seed <= 100; seed++) {
      const c = new Client(mall, mallSpawn, { latencyMs: 150, jitterMs: 40, lateChance: 0.05, lateInOrder, seed }, wanderer(seed))
      c.net.clock.at(1000, () => nudge(c, mall))
      c.frames(60 * 21)
      expect(maxOf(c.jumps)).toBeLessThan(0.15)
      if (c.corrections.length) corrected++
    }
    // Someone who walks into a wall is put back where they were by the wall itself.
    expect(corrected).toBeGreaterThan(90)
  }, 20_000)

  // Runs of 1000 with a late correction: 7, 14 and 9 when measured. With positions in centimetres it was 12, 25 and 16.
  it.each([[300, 10], [400, 19], [600, 13]])('settles after a %i ms stall of the uplink alone', (stallMs, limit) => {
    let corrected = 0
    let late = 0
    for (let seed = 1; seed <= 1000; seed++) {
      const c = new Client(mall, mallSpawn, { latencyMs: 75, jitterMs: 20, seed }, wanderer(seed))
      c.net.up.stall(3000, stallMs)
      c.frames(60 * 12)
      expect(c.jumps.filter((d) => d > 1).length).toBeLessThanOrEqual(1)
      if (c.corrections.length) corrected++
      // A step of difference can still appear where the last bit decides, at a wall corner or at the
      // step that empties the stamina, of which the wire has only 255 levels. It passes at once.
      const after = c.corrections.filter((x) => x.at > 3000 + stallMs + 2000)
      expect(after.length).toBeLessThanOrEqual(2)
      for (const { by } of after) expect(by).toBeLessThan(0.25)
      if (after.length) late++
    }
    // The server's queue of 8 overflowed, so most runs did need correcting.
    expect(corrected).toBeGreaterThan(600)
    expect(late).toBeLessThanOrEqual(limit)
  }, 60_000)
})

describe('Predictor at a door that opens', () => {
  // A corridor of 2 m across, with a door over the whole of it 10 m on.
  const corridor = (door: string) => MallMap.parse({
    cell: 0.5, w: 6, h: 60, rows: Array.from({ length: 60 }, (_, r) => (r === 0 || r === 59 ? '######' : r === 20 ? `#${door.repeat(4)}#` : '#....#')),
  })
  const run = (door: 'gate' | 'exit', from: number, input: (seq: number) => Input, opensAt: number, seed: number) => {
    const c = new Client(corridor(door === 'gate' ? 'G' : 'E'), standing(1.5, from), { latencyMs: 60, jitterMs: 15, seed }, input)
    c.net.server.doors = { gate: true, exit: true, [door]: false }
    c.net.clock.at(opensAt, () => (c.net.server.doors = OPEN))
    c.frames(60 * 6)
    expect(c.state.pos.z).toBeGreaterThan(12)
    expect(dist(c.predicted.get(c.net.server.lastSeq)!.pos, c.net.server.me.pos)).toBeLessThan(0.05)
    return c
  }

  // Until the news is here one is still held up, while the server walks on: that lead is made up for once.
  it.each(['gate', 'exit'] as const)('catches up once and smoothly when the %s opens in front of someone pushing against it', (door) => {
    for (let seed = 1; seed <= 50; seed++) {
      const c = run(door, 8, forward, 3000, seed)
      expect(c.corrections).toHaveLength(1)
      expect(c.corrections[0]!.by).toBeLessThan(0.6)
      expect(maxOf(c.jumps)).toBeLessThan(0.25)
    }
  })

  it.each(['gate', 'exit'] as const)('does so when the %s opens for someone who gets there at a run', (door) => {
    for (let seed = 1; seed <= 50; seed++) {
      // They reach the door 1.7 s in, just about when it opens.
      const c = run(door, 2, sprint, 1600 + 10 * seed, seed)
      expect(c.corrections.length).toBeLessThanOrEqual(1)
      for (const { by } of c.corrections) expect(by).toBeLessThan(1.2)
      expect(maxOf(c.jumps)).toBeLessThan(0.5)
    }
  })
})

describe('Predictor corrections', () => {
  function shoved(by: number) {
    const c = new Client(room(40), standing(20, 5), { latencyMs: 50 }, forward)
    c.frames(60)
    const from = c.jumps.length
    c.net.server.shove(by, 0)
    const x = c.visual.x
    const xs: number[] = []
    for (let i = 0; i < 60; i++) {
      c.frames(1)
      xs.push(c.visual.x - x)
    }
    expect(xs.at(-1)).toBeCloseTo(by, 2)
    return { xs, jumps: c.jumps.slice(from) }
  }

  it('snaps a 3 m shove in one frame', () => {
    const { xs, jumps } = shoved(3)
    expect(jumps.filter((d) => d > 0.1)).toHaveLength(1)
    // Nothing before that frame, everything after it.
    for (const x of xs) expect(Math.min(Math.abs(x), Math.abs(x - 3))).toBeLessThan(0.01)
  })

  it('eases a 0.5 m correction over about 100 ms', () => {
    const { xs, jumps } = shoved(0.5)
    expect(maxOf(jumps)).toBeLessThan(0.15)
    const easing = xs.filter((x) => x > 0.005 && x < 0.495).length * FRAME_MS
    expect(easing).toBeGreaterThanOrEqual(65)
    expect(easing).toBeLessThanOrEqual(120)
    xs.slice(1).forEach((x, i) => expect(x).toBeGreaterThanOrEqual(xs[i]! - 1e-6))
  })

  const serverAt = (x: number, z: number, flags = 0) => playerSnap(ME, x, z, { flags: PF_ALIVE | PF_CONNECTED | flags })
  function still() {
    const p = new Predictor(room(40))
    p.reset(standing(20, 20), OPEN)
    p.step(idle(1), OPEN)
    p.renderPos(0.5)
    return p
  }

  it('takes a correction under 2 cm without an offset, and one of 1.49 m with one', () => {
    const small = still()
    small.reconcile(serverAt(20.019, 20), 1, 1, OPEN)
    expect(small.renderPos(0.5).x).toBeCloseTo(20.019, 5)
    const large = still()
    large.reconcile(serverAt(21.49, 20), 1, 1, OPEN)
    expect(large.renderPos(0.5).x).toBeCloseTo(20, 5)
    const snap = still()
    snap.reconcile(serverAt(21.51, 20), 1, 1, OPEN)
    expect(snap.renderPos(0.5).x).toBeCloseTo(21.51, 5)
  })

  it('does not move the picture at any alpha when a correction arrives', () => {
    for (const alpha of [0, 0.3, 0.9]) {
      const p = new Predictor(room(40))
      p.reset(standing(20, 20), OPEN)
      for (let seq = 1; seq <= 5; seq++) p.step(sprint(seq), OPEN)
      const { x, z } = p.renderPos(alpha)
      p.reconcile(serverAt(20.4, 20.5), 1, 2, OPEN)
      const after = p.renderPos(alpha)
      expect(dist(after, { x, z })).toBeLessThan(1e-5)
    }
  })

  it('ignores a snapshot that acknowledges less than an earlier one', () => {
    const p = new Predictor(room(40))
    p.reset(standing(20, 20), OPEN)
    for (let seq = 1; seq <= 5; seq++) p.step(idle(seq), OPEN)
    p.reconcile(serverAt(20, 20), 1, 4, OPEN)
    p.reconcile(serverAt(25, 20), 1, 3, OPEN)
    expect(p.renderPos(1).x).toBe(20)
    expect(p.pending).toBe(1)
  })

  it('forgets inputs and offsets on reset', () => {
    const p = still()
    p.reconcile(serverAt(20.5, 20), 1, 0, OPEN)
    p.reset(standing(5, 6), OPEN)
    expect(p.pending).toBe(0)
    expect(p.renderPos(0.3)).toEqual(standing(5, 6).pos)
    // A new session may start counting acknowledgements from 0 again.
    p.reconcile(serverAt(10, 6), 1, 0, OPEN)
    expect(p.renderPos(0.3).x).toBe(10)
  })

  it('keeps a copy of the input', () => {
    const p = new Predictor(room(40))
    p.reset(standing(20, 20), OPEN)
    const inp = forward(1)
    const { pos } = p.step(inp, OPEN)
    inp.mz = -127
    p.reconcile(serverAt(20, 20), 1, 0, OPEN)
    expect(p.renderPos(1)).toEqual(pos)
  })
})

describe('Predictor stamina', () => {
  /** Client and server disagree at seq 10; returns whether each side sprints on the step after. */
  function after(stamina: number, winded: boolean, sprintingFlag: boolean, clientWinded = false) {
    const map = room(40)
    const p = new Predictor(map)
    p.reset({ ...standing(20, 5), stamina: clientWinded ? 0.05 : 0.9, winded: clientWinded }, OPEN)
    for (let seq = 1; seq <= 10; seq++) p.step(sprint(seq), OPEN)
    const server = { ...standing(20, 6), stamina, winded }
    p.reconcile(playerSnap(ME, 20, 6, { flags: sprintingFlag ? PF_SPRINTING : 0 }), stamina, 10, OPEN)
    const mine = p.step(sprint(11), OPEN)
    const theirs = moveStep(server, sprint(11), map, OPEN)
    return { mine, theirs }
  }

  it.each([
    ['server empty', 0, true, false, false],
    ['server sprinting on a little stamina', 0.1, false, true, true],
    ['server recovered', 0.5, false, false, true],
    ['server still winded, as we were', 0.1, true, false, true],
  ] as const)('follows the server when it disagrees: %s', (_, stamina, winded, flag, clientWinded) => {
    const { mine, theirs } = after(stamina, winded, flag, clientWinded)
    expect(mine.sprinting).toBe(theirs.sprinting)
    expect(mine.winded).toBe(theirs.winded)
    expect(mine.stamina).toBeCloseTo(theirs.stamina, 5)
  })
})

describe('Predictor on a stamina reading of 0, which is anything below 0.002', () => {
  /** Ours after one step from `stamina`, against a server that says 0; then whether the next step sprints. */
  function read(own: Partial<PlayerState>, buttons: number, serverSprints: boolean) {
    const p = new Predictor(room(40))
    p.reset({ ...standing(20, 5), ...own }, OPEN)
    const mine = p.step({ ...forward(1), buttons }, OPEN)
    p.reconcile(playerSnap(ME, mine.pos.x, mine.pos.z, { flags: PF_ALIVE | (serverSprints ? PF_SPRINTING : 0) }), 0, 1, OPEN)
    return { mine, next: p.step(sprint(2), OPEN) }
  }

  it('leaves us the last breath that we have by our own count', () => {
    // 6/900 less one step of sprinting, 5/900, is 1/900: not empty, though the wire says 0.
    const { mine, next } = read({ stamina: Math.fround(6 / 900) }, BTN_SPRINT, true)
    expect(mine.stamina).toBeGreaterThan(0)
    expect(Math.round(mine.stamina * 255)).toBe(0)
    expect(next.sprinting).toBe(true)
  })

  it('keeps us winded when we are', () => {
    const { mine, next } = read({ stamina: Math.fround(4 / 900) }, BTN_SPRINT, true)
    expect(mine).toMatchObject({ stamina: 0, winded: true })
    expect(next).toMatchObject({ sprinting: false, winded: true })
  })

  it('does not take it for proof when only the sprinting differs, and we count about the same', () => {
    // We walked and have 3/900; the server sprinted, so was not winded before, and may have kept a last bit.
    const { mine, next } = read({ stamina: 0 }, 0, true)
    expect(mine).toMatchObject({ sprinting: false, winded: false })
    expect(next.sprinting).toBe(true)
  })

  it('believes that we are winded when the server refused the sprint, or our own count is far off', () => {
    expect(read({ stamina: Math.fround(6 / 900) }, BTN_SPRINT, false).next).toMatchObject({ sprinting: false, winded: true })
    expect(read({ stamina: 0.5 }, BTN_SPRINT, true).next).toMatchObject({ sprinting: false, winded: true })
  })
})

it('renderPos reuses one object', () => {
  const p = new Predictor(room(10))
  p.reset(standing(5, 5), OPEN)
  const out = p.renderPos(0)
  for (let i = 0; i < 1000; i++) {
    if (i % 2) p.step(forward(i), OPEN)
    expect(p.renderPos((i % 10) / 10)).toBe(out)
  }
})
