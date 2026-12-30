/** Turns the game's state into what there is to hear: an `AudioView` each frame, and one-shots from the director. */
import type { Seen, Stage } from '../game/director'
import { settings } from '../game/settings'
import { isPresent, type BreakerView } from '../game/state'
import { ENTITY_FEEDING, ENTITY_HOLDING, ENTITY_HUNT, ENTITY_WINDED, MAX_PLAYERS, PF_CROUCHED, PF_SPRINTING, type EntitySnap, type PlayerSnap } from '../net/codec'
import type { Vec2 } from '../sim/types'
import type { AudioView, HeardEntity, OneShot, Walker } from './engine'
import { Motion } from './mix'

/** The server does not say whom it sees. This near, and hunting, it is after you often enough. */
const HUNTING_WITHIN = 15

const walker = (): Walker => ({ pos: { x: 0, z: 0 }, moving: false, sprinting: false, crouched: false })

/** Reuses one view, so that nothing is allocated per frame. */
export class AudioScene {
  private readonly meWalker = walker()
  private readonly beast: HeardEntity = { pos: { x: 0, z: 0 }, state: 0, moving: false, hunting: false }
  private readonly others = Array.from({ length: MAX_PLAYERS }, walker)
  private readonly view: AudioView = { me: null, others: this.others, entity: null, lightStage: 0 }
  private readonly myMotion = new Motion()
  private readonly beastMotion = new Motion()
  private readonly motions = Array.from({ length: MAX_PLAYERS }, () => new Motion())

  /** `body` is the player's own legs, or null while they have none. */
  setMe(at: Vec2, body: { sprinting: boolean; crouched: boolean } | null, dtMs: number): void {
    this.view.me = body && this.meWalker
    if (!body) {
      this.myMotion.lose()
      return
    }
    const { meWalker } = this
    meWalker.pos.x = at.x
    meWalker.pos.z = at.z
    meWalker.sprinting = body.sprinting
    meWalker.crouched = body.crouched
    meWalker.moving = this.myMotion.update(at, dtMs)
  }

  setOthers(players: readonly PlayerSnap[], phase: number, me: number | null, dtMs: number): void {
    for (let id = 0; id < MAX_PLAYERS; id++) {
      const w = this.others[id]!
      const motion = this.motions[id]!
      let p: PlayerSnap | null = null
      for (let i = 0; i < players.length; i++) if (players[i]!.id === id) p = players[i]!
      if (!p || id === me || !isPresent(p.flags, phase)) {
        motion.lose()
        w.moving = false
        continue
      }
      w.pos.x = p.x
      w.pos.z = p.z
      w.sprinting = (p.flags & PF_SPRINTING) !== 0
      w.crouched = (p.flags & PF_CROUCHED) !== 0
      w.moving = motion.update(p, dtMs)
    }
  }

  setEntity(snap: Pick<EntitySnap, 'x' | 'z' | 'state' | 'feeding'> | null, listener: Vec2, dtMs: number): void {
    this.view.entity = snap && this.beast
    if (!snap) {
      this.beastMotion.lose()
      return
    }
    const { beast } = this
    beast.pos.x = snap.x
    beast.pos.z = snap.z
    beast.state = snap.feeding ? ENTITY_FEEDING : snap.state
    beast.moving = this.beastMotion.update(snap, dtMs)
    const after = beast.state === ENTITY_HUNT || beast.state === ENTITY_WINDED || beast.state === ENTITY_HOLDING
    beast.hunting = after && Math.hypot(snap.x - listener.x, snap.z - listener.z) <= HUNTING_WITHIN
  }

  setPlace(lightStage: number): AudioView {
    this.view.lightStage = lightStage
    this.view.soft = settings.reduceIntensity
    return this.view
  }
}

/**
 * Plays what began between two stages. Scenes, the shutter and the lights come from the stage, so that they are heard
 * exactly when they are seen; the rest straight from the events, under the director's rule that nothing unseen is news.
 */
export function playCues(
  was: Stage,
  next: Stage,
  seen: Seen,
  /** Where these are. */
  at: { breakers: readonly BreakerView[]; gate: Vec2; exit: Vec2 },
  play: (kind: OneShot, at?: Vec2) => void,
): void {
  // Cut short with everything else.
  if (was.catches.length && !next.catches.length) play('catchFarOver')
  if (!seen.live || seen.epoch !== was.epoch) return
  if (next.catches !== was.catches) {
    for (const c of next.catches) if (!c.own && !was.catches.includes(c)) play(settings.reduceIntensity ? 'catchFarSoft' : 'catchFar', c.ghost ?? c)
  }
  // The catch scene brings its own sound, so that both start at the same instant.
  if (next.scene?.kind === 'escaped' && next.scene.since !== was.scene?.since) play('escaped')
  if (next.shutterFrom !== null && next.shutterFrom !== was.shutterFrom) play('shutter', at.gate)
  if (next.failing && next.failing.since !== was.failing?.since) play('lightsFail')
  for (let i = 0; i < seen.events.length; i++) {
    const ev = seen.events[i]!
    if (ev.kind === 'countdown') play('countdown')
    else if (ev.kind === 'breakerThrown') play('breaker', at.breakers[ev.breaker]?.pos)
    else if (ev.kind === 'exitOpen') play('shutter', at.exit)
  }
}
