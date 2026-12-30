/** Runs the local player ahead of the server and folds the server's answers back in. */
import type { MallMap } from '../sim/map'
import { moveStep } from '../sim/move'
import { RADIUS, WINDED_UNTIL, type Doors, type Input, type PlayerState, type Vec2 } from '../sim/types'
import { PF_CROUCHED, PF_FLASHLIGHT, PF_SPRINTING, UNITS_PER_M, type PlayerSnap } from './codec'

const MAX_PENDING = 60
/** Corrections below this are taken as they are; from `SNAP_M` up they are not smoothed either. */
const IGNORE_M = 0.02
const SNAP_M = 1.5
/** 100 ms, in 30 Hz steps. */
const EASE_STEPS = 3
/** Less than the slowest step there is, and more than what rounding a position to f32 changes. */
const MOVED_M = 0.0001
/** 1 s: how long to wait for an acknowledgement that reaches the stored inputs. */
const GAP_STEPS = 30
/** Half a unit of the wire's rounding (2.5 mm, 1/255), plus slack for float error. */
const POS_ROUNDING = 0.5 / UNITS_PER_M + 0.00001
const STAMINA_ROUNDING = 0.501 / 255

/** Rounding on both axes puts a point at most √2 × 1.25 mm into a corner. */
const NUDGE_STEP = 0.000125
const NUDGE_MAX = 0.002
const NUDGE_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const

/**
 * The value nearest to our own that the server's rounded `reading` allows. An exact value passes
 * through unchanged; one that is slightly off gets closer with every reading, as each allows a
 * different step. When ours is too far off to be that, the reading itself.
 */
function refine(own: number, reading: number, rounding: number): number {
  const d = own - reading
  if (Math.abs(d) > 2 * rounding) return reading
  return Math.abs(d) <= rounding ? own : Math.fround(reading + Math.sign(d) * rounding)
}

/**
 * Rounding can put a player who hugs a wall into it, where every move along the wall is refused.
 * Returns the nearest free point within the rounding error, or `p` itself if there is none.
 */
function freeSpot(p: Vec2, map: MallMap, doors: Doors): Vec2 {
  if (!map.circleBlocked(p, RADIUS, doors)) return p
  for (let r = NUDGE_STEP; r <= NUDGE_MAX; r += NUDGE_STEP) {
    for (const [x, z] of NUDGE_DIRS) {
      const k = x && z ? r * Math.SQRT1_2 : r
      const q = { x: Math.fround(p.x + x * k), z: Math.fround(p.z + z * k) }
      if (!map.circleBlocked(q, RADIUS, doors)) return q
    }
  }
  return p
}

/** The local player's own record in a snapshot. */
export type ServerSelf = Pick<PlayerSnap, 'x' | 'z' | 'yaw' | 'pitch' | 'flags'>

interface Step { inp: Input; after: PlayerState }

export class Predictor {
  /** Steps the server has not acknowledged, oldest first. */
  private steps: Step[] = []
  /** The state at the last acknowledged input; −1 when there was none since `reset`. */
  private acked: { seq: number; state: PlayerState }
  /** The newest input dropped by the cap, and the step at which its loss first mattered. */
  private droppedSeq = -1
  private gapAt: number | null = null
  private current: PlayerState
  /** Where the current render step starts. */
  private readonly from: Vec2 = { x: 0, z: 0 }
  /** What the picture is off by, fading to nothing over the `EASE_STEPS` after `offsetAt`. */
  private readonly offset: Vec2 = { x: 0, z: 0 }
  private offsetAt = 0
  private stepCount = 0
  /** Whether the last step got the player anywhere. */
  moved = false
  private alpha = 0
  private readonly out: Vec2 = { x: 0, z: 0 }

  constructor(private readonly map: MallMap) {
    this.current = {
      pos: { x: 0, z: 0 }, yaw: 0, pitch: 0, stamina: 1, winded: false, crouched: false, sprinting: false, flashlight: false,
    }
    this.acked = { seq: -1, state: this.current }
  }

  /** Unacknowledged inputs held for replay, at most 60. */
  get pending(): number {
    return this.steps.length
  }

  /** Starts over from `at`: at first join, after a reconnect, or after the page was hidden. */
  reset(at: PlayerState, doors: Doors): void {
    const state = { ...at, pos: freeSpot(at.pos, this.map, doors) }
    this.steps = []
    this.acked = { seq: -1, state }
    this.droppedSeq = -1
    this.gapAt = null
    this.current = state
    this.from.x = state.pos.x
    this.from.z = state.pos.z
    this.offset.x = this.offset.z = 0
    this.alpha = 0
  }

  /** Applies `inp` at once and remembers it until acknowledged. */
  step(inp: Input, doors: Doors): PlayerState {
    this.from.x = this.current.pos.x
    this.from.z = this.current.pos.z
    this.current = moveStep(this.current, inp, this.map, doors)
    const { pos } = this.current
    this.moved = Math.abs(pos.x - this.from.x) > MOVED_M || Math.abs(pos.z - this.from.z) > MOVED_M
    this.steps.push({ inp: { ...inp }, after: this.current })
    if (this.steps.length > MAX_PENDING) this.droppedSeq = this.steps.shift()!.inp.seq
    this.stepCount++
    this.alpha = 0
    return this.current
  }

  /**
   * Takes the server's state after input `ackSeq` and replays everything newer on top. Call it once
   * per snapshot, in tick order; one that acknowledges less than an earlier one is ignored.
   */
  reconcile(self: ServerSelf, stamina: number, ackSeq: number, doors: Doors): void {
    if (ackSeq < this.acked.seq || this.awaitingAck(ackSeq)) return
    let known = ackSeq === this.acked.seq ? this.acked.state : null
    while (this.steps.length && this.steps[0]!.inp.seq <= ackSeq) {
      const { inp, after } = this.steps.shift()!
      if (inp.seq === ackSeq) known = after
    }

    let state = this.fromServer(self, stamina, known, doors)
    this.acked = { seq: ackSeq, state }
    for (const s of this.steps) {
      state = moveStep(state, s.inp, this.map, doors)
      s.after = state
    }

    const dx = state.pos.x - this.current.pos.x
    const dz = state.pos.z - this.current.pos.z
    this.current = state
    // Moving both ends of the render step by the same amount keeps the picture still at any alpha.
    this.from.x += dx
    this.from.z += dz
    if (Math.hypot(dx, dz) >= IGNORE_M) this.absorb(dx, dz)
  }

  /**
   * Where to draw the player, `alpha` (0..1) of the way through the current step. Returns the same
   * object every time: copy it to keep it.
   */
  renderPos(alpha: number): Vec2 {
    this.alpha = alpha
    const { from, offset, out } = this
    const to = this.current.pos
    const k = this.offsetLeft()
    out.x = from.x + (to.x - from.x) * alpha + offset.x * k
    out.z = from.z + (to.z - from.z) * alpha + offset.z * k
    return out
  }

  /**
   * After a long stall the server first repeats an old acknowledgement, and the inputs right after
   * it are gone: replaying the rest would snap to a wrong place, then again to the right one. Its
   * next real answer is about a round trip away, so wait for that, but not for ever.
   */
  private awaitingAck(ackSeq: number): boolean {
    if (ackSeq >= this.droppedSeq) {
      this.gapAt = null
      return false
    }
    this.gapAt ??= this.stepCount
    return this.stepCount - this.gapAt < GAP_STEPS
  }

  /**
   * The wire rounds position and stamina and leaves out `winded`, so the server's state is read
   * together with `known`, our own after the same input.
   */
  private fromServer(self: ServerSelf, stamina: number, known: PlayerState | null, doors: Doors): PlayerState {
    const pos = { x: self.x, z: self.z }
    if (known) {
      pos.x = refine(known.pos.x, self.x, POS_ROUNDING)
      pos.z = refine(known.pos.z, self.z, POS_ROUNDING)
    }
    const nearStamina = known !== null && Math.abs(known.stamina - stamina) <= 2 * STAMINA_ROUNDING
    const sprinting = (self.flags & PF_SPRINTING) !== 0

    let winded = (known ?? this.acked.state).winded
    if (!nearStamina || known.sprinting !== sprinting) {
      // Nobody winded can sprint; but a sprint that ends on a reading of 0 may have winded them.
      if (stamina >= WINDED_UNTIL || (sprinting && stamina > 0)) winded = false
      // The same input made us sprint, so only being winded can have stopped the server.
      else if (known?.sprinting && !sprinting) winded = true
      // Ours is no guide. A reading of 0 is nearly always the 0 that winds, and else a last 0.001.
      else if (stamina === 0 && !nearStamina) winded = true
    }
    return {
      pos: freeSpot(pos, this.map, doors),
      yaw: self.yaw,
      pitch: self.pitch,
      stamina: known ? refine(known.stamina, stamina, STAMINA_ROUNDING) : stamina,
      winded,
      crouched: (self.flags & PF_CROUCHED) !== 0,
      sprinting,
      flashlight: (self.flags & PF_FLASHLIGHT) !== 0,
    }
  }

  /** Hides a correction the picture has not made yet, or gives up when it is too large. */
  private absorb(dx: number, dz: number): void {
    const { offset } = this
    const k = this.offsetLeft()
    offset.x = offset.x * k - dx
    offset.z = offset.z * k - dz
    if (Math.hypot(offset.x, offset.z) >= SNAP_M) offset.x = offset.z = 0
    this.offsetAt = this.stepCount + this.alpha
  }

  private offsetLeft(): number {
    const age = this.stepCount + this.alpha - this.offsetAt
    return Math.min(Math.max(1 - age / EASE_STEPS, 0), 1)
  }
}
