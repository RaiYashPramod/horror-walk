/** A deterministic network and server for netcode tests: manual clock, seeded randomness, no timers. */
import {
  PF_ALIVE, PF_CONNECTED, PF_CROUCHED, PF_FLASHLIGHT, PF_SPRINTING, UNITS_PER_M,
  type EntitySnap, type PlayerSnap, type Snapshot,
} from '../src/net/codec'
import { MallMap, type MapDataPart } from '../src/sim/map'
import { moveStep } from '../src/sim/move'
import { BTN_CROUCH, BTN_SPRINT, type Doors, type Input, type PlayerState } from '../src/sim/types'

export const TICK_MS = 1000 / 30
export const FRAME_MS = 1000 / 60

/** mulberry32: 0..1. */
export function prng(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export class ManualClock {
  now = 0
  private order = 0
  private events: { at: number; order: number; fn: () => void }[] = []

  at(at: number, fn: () => void): void {
    this.events.push({ at: Math.max(at, this.now), order: this.order++, fn })
    this.events.sort((a, b) => a.at - b.at || a.order - b.order)
  }

  readonly setTimer = (fn: () => void, ms: number): void => this.at(this.now + ms, fn)

  advanceTo(t: number): void {
    while (this.events.length && this.events[0]!.at <= t) {
      const e = this.events.shift()!
      this.now = e.at
      e.fn()
    }
    this.now = t
  }

  advance(ms: number): void {
    this.advanceTo(this.now + ms)
  }
}

/**
 * A late message arrives 400 ms late. By default later ones overtake it, which is harsher on ordering
 * than TCP allows; with `lateInOrder` it holds back everything behind it, as a retransmission does.
 */
export interface LinkOptions { latencyMs: number; jitterMs?: number; seed?: number; lateInOrder?: boolean }

const LATE_MS = 400

/** One direction, in order like TCP except as described for late messages. */
export class Link {
  private readonly rand: () => number
  private lastArrival = 0
  private stallFrom = Infinity
  private stallTo = Infinity

  constructor(private readonly clock: ManualClock, private readonly o: LinkOptions) {
    this.rand = prng(o.seed ?? 1)
  }

  /** Whatever would arrive in the window arrives at its end instead, all at once. */
  stall(fromMs: number, forMs: number): void {
    this.stallFrom = fromMs
    this.stallTo = fromMs + forMs
  }

  send(deliver: () => void, lateChance = 0): void {
    let at = this.clock.now + this.o.latencyMs + (this.rand() * 2 - 1) * (this.o.jitterMs ?? 0)
    const late = this.rand() < lateChance
    if (late) at += LATE_MS
    const overtaken = late && !this.o.lateInOrder
    if (!overtaken) at = Math.max(at, this.lastArrival)
    if (at >= this.stallFrom && at < this.stallTo) at = this.stallTo
    if (!overtaken) this.lastArrival = at
    this.clock.at(at, deliver)
  }
}

/** Both doors open, as for most of what moves in tests. */
export const OPEN: Doors = { gate: true, exit: true }

export const standing = (x: number, z: number): PlayerState => ({
  pos: { x: Math.fround(x), z: Math.fround(z) }, yaw: 0, pitch: 0, stamina: 1, winded: false, crouched: false, sprinting: false, flashlight: false,
})

export const playerSnap = (id: number, x: number, z: number, over: Partial<PlayerSnap> = {}): PlayerSnap => ({
  id, flags: PF_ALIVE | PF_CONNECTED, floor: 0, x, z, yaw: 0, pitch: 0, grabs: 0, struggle: 0, struggleLeft: 0, ...over,
})

export const snapshot = (tick: number, players: PlayerSnap[], over: Partial<Snapshot> = {}): Snapshot => ({
  tick, phase: 2, timeLeftS: 100, lightStage: 0, breakers: 0, needed: 3, doors: OPEN, hold: 0, ackSeq: 0, stamina: 1,
  players, entity: null, ...over,
})

/** As the wire rounds positions. */
const onWire = (v: number) => Math.round(v * UNITS_PER_M) / UNITS_PER_M

export const ME = 0

/** Player `ME` is simulated from inputs with the real server's queue rules; others are scripted. */
export class FakeServer {
  tick = 0
  me: PlayerState
  lastSeq = 0
  /** Exact server state after each applied input. */
  readonly applied = new Map<number, PlayerState>()
  onSnapshot: (s: Snapshot) => void = () => {}
  remotes: (tick: number) => PlayerSnap[] = () => []
  entity: (tick: number) => EntitySnap | null = () => null
  doors = OPEN
  private queue: Input[] = []

  /** The first tick runs at `startMs` on the shared clock; server time is 0 there. */
  constructor(private readonly clock: ManualClock, private readonly map: MallMap, spawn: PlayerState, private readonly startMs = 0) {
    this.me = spawn
    this.schedule()
  }

  get serverMs(): number {
    return this.clock.now - this.startMs
  }

  /** The true fractional tick. */
  tickAt(nowMs: number): number {
    return (nowMs - this.startMs) / TICK_MS
  }

  receive(inp: Input): void {
    if (inp.seq <= (this.queue.at(-1)?.seq ?? this.lastSeq)) return
    if (this.queue.length === 8) this.queue.shift()
    this.queue.push(inp)
  }

  shove(dx: number, dz: number): void {
    this.me = { ...this.me, pos: { x: Math.fround(this.me.pos.x + dx), z: Math.fround(this.me.pos.z + dz) } }
  }

  private schedule(): void {
    this.clock.at(this.startMs + (this.tick + 1) * TICK_MS, () => {
      this.step()
      this.schedule()
    })
  }

  private step(): void {
    this.tick++
    for (let n = this.queue.length > 4 ? 2 : Math.min(this.queue.length, 1); n > 0; n--) {
      const inp = this.queue.shift()!
      this.me = moveStep(this.me, inp, this.map, this.doors)
      this.lastSeq = inp.seq
      this.applied.set(inp.seq, this.me)
    }
    if (this.tick % 2 === 0) this.onSnapshot(this.snapshot())
  }

  private snapshot(): Snapshot {
    const { pos, yaw, pitch, stamina, crouched, sprinting, flashlight } = this.me
    const flags = PF_ALIVE | PF_CONNECTED | (crouched ? PF_CROUCHED : 0) | (sprinting ? PF_SPRINTING : 0) | (flashlight ? PF_FLASHLIGHT : 0)
    return snapshot(this.tick, [playerSnap(ME, onWire(pos.x), onWire(pos.z), { yaw, pitch, flags }), ...this.remotes(this.tick)], {
      doors: this.doors,
      ackSeq: this.lastSeq,
      stamina: Math.round(stamina * 255) / 255,
      entity: this.entity(this.tick),
    })
  }
}

export interface NetOptions extends LinkOptions { lateChance?: number }

/** A server behind a pair of links, delivering snapshots to `onSnapshot` and inputs from `sendInput`. */
export class FakeNet {
  readonly clock = new ManualClock()
  readonly server: FakeServer
  readonly up: Link
  readonly down: Link
  onSnapshot: (s: Snapshot) => void = () => {}

  constructor(map: MallMap, spawn: PlayerState, o: NetOptions, startMs = 0) {
    const seed = o.seed ?? 1
    this.up = new Link(this.clock, { ...o, seed: seed * 2 })
    this.down = new Link(this.clock, { ...o, seed: seed * 2 + 1 })
    this.server = new FakeServer(this.clock, map, spawn, startMs)
    this.server.onSnapshot = (s) => this.down.send(() => this.onSnapshot(s), o.lateChance)
  }

  sendInput(inp: Input): void {
    this.up.send(() => this.server.receive(inp))
  }

  ping(onPong: (clientMs: number, serverMs: number, tick: number) => void): void {
    const sent = this.clock.now
    this.up.send(() => {
      const { serverMs, tick } = this.server
      this.down.send(() => onPong(sent, serverMs, tick))
    })
  }

  stall(fromMs: number, forMs: number): void {
    this.up.stall(fromMs, forMs)
    this.down.stall(fromMs, forMs)
  }
}

/** A walled square room of `side` metres. */
export function room(side: number): MallMap {
  const n = side * 2
  const rows = Array.from({ length: n }, (_, r) => (r === 0 || r === n - 1 ? '#'.repeat(n) : `#${'.'.repeat(n - 2)}#`))
  return MallMap.parse({ id: 1, cell: 0.5, w: n, h: n, rows })
}

/** Holds each random direction and button set for a third of a second to a second. */
export function wanderer(seed: number): (seq: number) => Input {
  const rand = prng(seed)
  let left = 0
  let held = { mx: 0, mz: 0, buttons: 0, turn: 0 }
  let yaw = 0
  return (seq) => {
    if (left-- <= 0) {
      left = 10 + Math.floor(rand() * 20)
      const buttons = (rand() < 0.6 ? BTN_SPRINT : 0) | (rand() < 0.15 ? BTN_CROUCH : 0)
      held = { mx: Math.round(rand() * 254 - 127), mz: Math.round(rand() * 254 - 127), buttons, turn: Math.round(rand() * 1200 - 600) }
    }
    yaw = (yaw + held.turn) & 0xffff
    return { seq, viewTick: 0, mx: held.mx, mz: held.mz, yaw, pitch: 0, buttons: held.buttons }
  }
}

/** `map` as MapData messages, its runs cut into `n` of them. */
export function mapParts(map: MallMap, n = 1): MapDataPart[] {
  const runs: number[] = []
  for (let r = 0; r < map.h; r++) {
    for (let c = 0; c < map.w; c++) {
      const kind = map.kindAt(c, r).charCodeAt(0)
      if (runs.at(-1) === kind && runs.at(-2)! < 255) runs[runs.length - 2]!++
      else runs.push(1, kind)
    }
  }
  const size = 2 * Math.ceil(runs.length / 2 / n)
  return Array.from({ length: n }, (_, part) => ({
    part, parts: n, runs: Uint8Array.from(runs.slice(part * size, (part + 1) * size)),
    head: part ? null : { seed: [map.seed, 0], w: map.w, h: map.h, rooms: [...map.rooms] },
  }))
}
