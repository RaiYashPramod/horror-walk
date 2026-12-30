/** Whom it has hold of, as others see it: in its hands, off the floor and kicking. */
import type { PlayerSnap } from '../net/codec'
import type { Vec2 } from '../sim/types'
import { type EntityFigure, holdTime } from './entityFigure'
import type { Fall } from './playerFigure'
import { clamp } from './rig'

/** How long it takes to pull them in. */
const PULL_MS = 300
/** Metres. No further than this are they pulled from where they stand. */
const PULL_MAX = 1.5

export class Struggler implements Fall {
  /** Simulation space. */
  readonly at: Vec2 = { x: 0, z: 0 }
  yaw = 0
  lift = 0
  readonly tip = 0
  /** Seconds. */
  kicked = 0
  fight = 0
  private who: number | null = null
  private readonly grip = { ahead: 0, up: 0 }

  /** Call every frame. `held` is null while there is nobody. */
  update(held: PlayerSnap | null, ghost: Vec2 | null, entity: Pick<EntityFigure, 'grip'>, dtMs: number, soft: boolean): void {
    if (!held || !ghost) {
      this.who = null
      return
    }
    if (held.id !== this.who) {
      this.who = held.id
      this.kicked = 0
    }
    this.kicked += dtMs / 1000
    const pull = clamp((this.kicked * 1000) / PULL_MS, 0, 1)
    const way = Math.atan2(held.x - ghost.x, held.z - ghost.z)
    this.yaw = way + Math.PI
    this.fight = soft ? 0.4 : 1
    this.lift = 0
    this.at.x = held.x
    this.at.z = held.z
    const { grip } = this
    // The plain shapes hold nobody: they stand before it and struggle there.
    if (!entity.grip(0, grip)) return
    const taken = grip.up
    entity.grip(holdTime(1000 * this.kicked), grip)
    this.lift = Math.max(grip.up - taken, 0) * pull
    const dx = ghost.x + grip.ahead * Math.sin(way) - held.x
    const dz = ghost.z + grip.ahead * Math.cos(way) - held.z
    const share = pull * Math.min(PULL_MAX / Math.max(Math.hypot(dx, dz), 0.001), 1)
    this.at.x += dx * share
    this.at.z += dz * share
  }
}
