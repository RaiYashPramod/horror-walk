/** Plays other players and the entity back slightly in the past, between two known snapshots. */
import { TICK_MS } from './clock'
import type { EntitySnap, PlayerSnap, Snapshot } from './codec'

const SNAPSHOT_MS = 2 * TICK_MS
const MIN_DELAY_MS = 100
const MAX_DELAY_MS = 300
/** 5 ms of delay per 100 ms of time. */
const DELAY_EASE = 0.05
const KEEP_TICKS = 30
/** Dry for longer than this counts as a stall. */
const HOLD_TICKS = 250 / TICK_MS
/** After a gap the view plays at up to this speed until it is back at its delay... */
const CATCH_UP = 2
/** ...unless it is further off than this, when it jumps. */
const JUMP_TICKS = 500 / TICK_MS

export interface View {
  players: PlayerSnap[]
  entity: EntitySnap | null
  /** The server tick this view shows, rounded; goes into `Input.viewTick`. */
  viewTick: number
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
const lerp = (a: number, b: number, k: number) => a + (b - a) * k

/** Along the shorter way round, in 0..65536 (exclusive). */
function lerpYaw(a: number, b: number, k: number): number {
  const turn = ((b - a + 98304) & 0xffff) - 32768
  return (a + turn * k + 65536) % 65536
}

/** Writes into `out` the record `k` of the way from `a` to `b`; whatever cannot be blended is `a`'s. */
function blendPlayer(out: PlayerSnap, a: PlayerSnap, b: PlayerSnap, k: number): void {
  const t = a.floor === b.floor ? k : 0
  out.id = a.id
  out.flags = a.flags
  out.floor = a.floor
  out.x = lerp(a.x, b.x, t)
  out.z = lerp(a.z, b.z, t)
  out.yaw = lerpYaw(a.yaw, b.yaw, t)
  out.pitch = lerp(a.pitch, b.pitch, t)
  out.grabs = a.grabs
  out.struggle = a.struggle
  out.struggleLeft = a.struggleLeft
}

function blendEntity(out: EntitySnap, a: EntitySnap, b: EntitySnap, k: number): void {
  const t = a.floor === b.floor ? k : 0
  out.state = a.state
  out.feeding = a.feeding
  out.floor = a.floor
  out.x = lerp(a.x, b.x, t)
  out.z = lerp(a.z, b.z, t)
  out.yaw = lerpYaw(a.yaw, b.yaw, t)
}

function findPlayer(players: PlayerSnap[], id: number): PlayerSnap | null {
  for (let i = 0; i < players.length; i++) if (players[i]!.id === id) return players[i]!
  return null
}

export class SnapshotBuffer {
  /** Ordered by tick. */
  private snaps: Snapshot[] = []
  private delay = 2 * SNAPSHOT_MS
  private targetDelay = 2 * SNAPSHOT_MS
  private delaySet = false
  private lastServerTick: number | null = null
  /** The tick on screen. */
  private playhead: number | null = null
  /** The newer of the two snapshots on screen: anything up to it arrives too late to be used. */
  private usedTick = -1
  private dry = false

  private readonly view: View = { players: [], entity: null, viewTick: 0 }
  private readonly pool: PlayerSnap[] = []
  private readonly entity: EntitySnap = { state: 0, floor: 0, x: 0, z: 0, yaw: 0, feeding: false }

  /** How far the view is behind the server: still easing toward the value last set. */
  get delayMs(): number {
    return this.delay
  }

  /** Whether the view has been frozen on the newest snapshot for over 250 ms. */
  get stalled(): boolean {
    return this.dry
  }

  /** `_recvMs` is not needed: snapshots are placed by their own tick. */
  push(snap: Snapshot, _recvMs: number): void {
    const { snaps } = this
    if (snap.tick <= this.usedTick) return
    let at = snaps.length
    while (at > 0 && snaps[at - 1]!.tick > snap.tick) at--
    if (at > 0 && snaps[at - 1]!.tick === snap.tick) return
    if (at < snaps.length && snap.tick < snaps.at(-1)!.tick - KEEP_TICKS) return
    snaps.splice(at, 0, snap)
    const oldest = snaps.at(-1)!.tick - KEEP_TICKS
    while (snaps[0]!.tick < oldest) snaps.shift()
  }

  /**
   * Aims for a buffer of 2 snapshot intervals + 2 × jitter, within 100..300 ms. The newest snapshot
   * is already one trip old when it arrives, so half the round trip comes on top. The first call
   * takes effect at once, so make it when `ClockSync` is synced; later ones are eased in.
   */
  setDelay(rttJitterMs: number, rttMs: number): void {
    this.targetDelay = clamp(2 * SNAPSHOT_MS + 2 * rttJitterMs, MIN_DELAY_MS, MAX_DELAY_MS) + rttMs / 2
    if (!this.delaySet) this.delay = this.targetDelay
    this.delaySet = true
  }

  /**
   * The world as of `serverTick` (from `ClockSync.serverTickAt`) minus the delay, or null before the
   * first snapshot. Never plays backwards. The result and everything in it is overwritten by the
   * next call: copy what you keep.
   */
  sample(serverTick: number): View | null {
    const { snaps, view } = this
    if (snaps.length === 0) return null
    this.advance(serverTick)
    const playhead = this.playhead!

    let i = snaps.length - 1
    while (i > 0 && snaps[i]!.tick > playhead) i--
    const a = snaps[i]!
    const b = playhead > a.tick && i + 1 < snaps.length ? snaps[i + 1]! : a
    const k = a === b ? 0 : (playhead - a.tick) / (b.tick - a.tick)
    this.usedTick = b.tick

    let n = 0
    for (let j = 0; j < a.players.length; j++) {
      const p = a.players[j]!
      blendPlayer(this.slot(n++), p, findPlayer(b.players, p.id) ?? p, k)
    }
    if (a !== b) {
      for (let j = 0; j < b.players.length; j++) {
        const p = b.players[j]!
        if (!findPlayer(a.players, p.id)) blendPlayer(this.slot(n++), p, p, 0)
      }
    }
    view.players.length = n

    const from = a.entity ?? b.entity
    if (from) blendEntity(this.entity, from, b.entity ?? from, k)
    view.entity = from ? this.entity : null
    view.viewTick = Math.round(Math.max(playhead, a.tick))
    return view
  }

  /** Forgets everything, for a new connection or a new map. */
  reset(): void {
    this.snaps = []
    this.delaySet = false
    this.lastServerTick = null
    this.playhead = null
    this.usedTick = -1
    this.dry = false
  }

  private advance(serverTick: number): void {
    const elapsed = Math.max(serverTick - (this.lastServerTick ?? serverTick), 0)
    this.lastServerTick = serverTick
    const ease = elapsed * TICK_MS * DELAY_EASE
    this.delay += clamp(this.targetDelay - this.delay, -ease, ease)

    const target = serverTick - this.delay / TICK_MS
    const newest = this.snaps.at(-1)!.tick
    this.dry = target - newest > HOLD_TICKS
    let next = target
    if (this.playhead !== null && Math.abs(target - this.playhead) <= JUMP_TICKS) {
      next = clamp(target, this.playhead, this.playhead + elapsed * CATCH_UP)
    }
    this.playhead = Math.min(next, newest)
  }

  private slot(i: number): PlayerSnap {
    this.pool[i] ??= { id: 0, flags: 0, floor: 0, x: 0, z: 0, yaw: 0, pitch: 0, grabs: 0, struggle: 0, struggleLeft: 0 }
    return (this.view.players[i] = this.pool[i]!)
  }
}
