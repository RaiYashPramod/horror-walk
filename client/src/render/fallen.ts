/** Where somebody caught is, frame by frame, and the torch they let fall. */
import type { Catch } from '../game/director'
import { roomiest } from '../game/catchScene'
import { ghostTime, ONLOOK_MS, torchLevel, victimPose } from '../game/onlookScene'
import { settings } from '../game/settings'
import type { Vec2 } from '../sim/types'
import { DroppedTorch } from './droppedTorch'
import type { EntityFigure } from './entityFigure'
import { wrap } from './rig'

/** Metres. No further than this are they pulled from where they stood. */
const PULL_MAX = 1.5

export class Fallen {
  readonly torch = new DroppedTorch()
  of: Catch | null = null
  /**
   * Whether their figure is this one's to pose rather than the snapshot's. Set by a catch for as long as the round
   * holds it; a state in which somebody is down and not yet out would set it too.
   */
  lying = false
  /** Simulation space. */
  readonly at: Vec2 = { x: 0, z: 0 }
  yaw = 0
  lift = 0
  tip = 0
  /** Of the torch, 0..1. */
  level = 0
  kicked = 0
  fight = 0
  private readonly pose = { pull: 0, tip: 0, kicked: 0, fight: 0 }
  private readonly grip = { ahead: 0, up: 0 }
  /** Metres its hands have them off the floor. */
  private raised = 0
  private readonly held: Vec2 = { x: 0, z: 0 }
  /** Which way they are to face, counted on from how they were drawn, so that they are only ever turned one way. */
  private facing = 0
  /** Where they were drawn when it took them. */
  private readonly from = { x: 0, z: 0, yaw: 0 }
  /** Which way their head comes to lie, and their torch shines, chosen for the room there is. */
  private head = 0

  /** `drawn` is where this client has them, which is a little behind where they were caught. */
  start(
    c: Catch, drawn: { x: number; z: number; yaw: number }, entity: Pick<EntityFigure, 'grip'>, blocked: (at: Vec2) => boolean,
  ): void {
    this.of = c
    this.lying = true
    this.held.x = c.x
    this.held.z = c.z
    this.from.x = drawn.x
    this.from.z = drawn.z
    this.facing = this.from.yaw = drawn.yaw
    if (c.ghost) {
      this.face(Math.atan2(c.ghost.x - c.x, c.ghost.z - c.z))
      // To where it will let go of them: there they come to lie.
      this.hold(c, c.ghost, ONLOOK_MS.release, entity)
    } else this.face(c.yaw)
    this.raised = 0
    // `roomiest` looks about in the scene, where z runs the other way. Away from it: they go over backwards.
    this.head = roomiest({ x: this.held.x, z: -this.held.z }, this.facing + Math.PI, blocked)
  }

  clear(): void {
    this.of = null
    this.lying = false
    this.level = 0
    this.torch.set(this.at, 0, 0)
  }

  /**
   * `tMs` after the catch. `ghost` is where the entity is drawn and `entity` its figure; `dark` keeps the torch out
   * of sight.
   */
  update(
    tMs: number, ghost: Vec2 | null, entity: Pick<EntityFigure, 'grip'>, dark: boolean,
  ): void {
    const c = this.of!
    // With nothing seen to have taken them, they simply lie there.
    const t = c.ghost ? tMs : Infinity
    const pose = victimPose(t, this.pose)
    if (ghost && c.ghost && tMs < ONLOOK_MS.release) this.hold(c, ghost, tMs, entity)
    const { from } = this
    this.at.x = from.x + (this.held.x - from.x) * pose.pull
    this.at.z = from.z + (this.held.z - from.z) * pose.pull
    this.lift = this.raised * (1 - pose.tip)
    this.tip = pose.tip
    this.kicked = pose.kicked
    this.fight = pose.fight
    // Pulled round to face it as they are pulled in, then over backwards to where there is room for them.
    this.yaw = from.yaw + (this.facing - from.yaw) * pose.pull + wrap(this.head - Math.PI - this.facing) * pose.tip
    this.level = dark ? 0 : torchLevel(tMs, c.player, settings.reduceIntensity)
    this.torch.set(c, this.head, this.level)
  }

  /**
   * Into its hands, which are straight before it on the way to where they stood: as far out as its clip has them, and
   * as much higher as the clip has lifted them since it took hold.
   */
  private hold(c: Catch, ghost: Vec2, tMs: number, entity: Pick<EntityFigure, 'grip'>): void {
    const { grip } = this
    if (!entity.grip(0, grip)) return
    const taken = grip.up
    entity.grip(tMs < ONLOOK_MS.kill ? 0 : ghostTime(tMs), grip)
    this.raised = Math.max(grip.up - taken, 0)
    const way = Math.atan2(c.x - ghost.x, c.z - ghost.z)
    const x = ghost.x + grip.ahead * Math.sin(way)
    const z = ghost.z + grip.ahead * Math.cos(way)
    const share = Math.min(PULL_MAX / Math.max(Math.hypot(x - c.x, z - c.z), 0.001), 1)
    this.held.x = c.x + (x - c.x) * share
    this.held.z = c.z + (z - c.z) * share
    this.face(way + Math.PI)
  }

  /** Never by the long way round from where they faced last: past half a turn it goes on counting. */
  private face(yaw: number): void {
    this.facing += wrap(yaw - this.facing)
  }
}
