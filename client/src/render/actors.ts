// Everything in the maze that is not the maze: the other players and what hunts them.
// Plain shapes until the modelled figures arrive, and for good if they do not.
import { normalView, positionViewDirection, uv } from 'three/tsl'
import * as THREE from 'three/webgpu'
import type { Catch } from '../game/director'
import { ghostClip, ghostTime, ONLOOK_MS } from '../game/onlookScene'
import { settings } from '../game/settings'
import { isPresent } from '../game/state'
import { ENTITY_HOLDING, MAX_PLAYERS, PF_ALIVE, PF_FLASHLIGHT, PF_HELD, type EntitySnap, type PlayerSnap } from '../net/codec'
import type { Vec2 } from '../sim/types'
import type { AssetLibrary } from './assets'
import { Fallen } from './fallen'
import type { MallLights } from './lights'
import { EntityFigure, FADE_MS, holdTime } from './entityFigure'
import { Struggler } from './struggler'
import { CONE_LENGTH, Hands, PlayerFigure } from './playerFigure'
import { dress, type Model, modelOf, Rig } from './rig'
import type { TierSettings } from './tiers'

export { EntityFigure, entityClip, eyeScale, fadeStep } from './entityFigure'
export { playerClip } from './playerFigure'
export { Rig } from './rig'

/** Haze lit by a torch: densest at the lens, gone at the far end and at the rim. */
function beamMaterial(): THREE.Material {
  const beam = new THREE.MeshBasicNodeMaterial({
    color: 0xfff1dc, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false,
  })
  const facing = normalView.dot(positionViewDirection).abs()
  beam.opacityNode = uv().y.pow(2.5).mul(facing.pow(1.5)).mul(0.16)
  return beam
}

export class Actors {
  readonly entity: EntityFigure
  private readonly figures: PlayerFigure[]
  private readonly prey: Vec2 = { x: 0, z: 0 }
  private readonly castShadow: boolean
  private playerModel: Model | null = null
  private hands: Hands | null = null
  private readonly fallen = Array.from({ length: MAX_PLAYERS }, () => new Fallen())
  private readonly struggler = new Struggler()
  private catches: readonly Catch[] = []
  /** The catch the entity is acting out, if this client is to see it from outside. */
  private lunge: Catch | null = null
  private now = 0
  private readonly moment = { at: 0 }
  private readonly drawn = { x: 0, z: 0, yaw: 0 }
  /** Whether it is taking somebody where this client is to watch, or just has. */
  showing = false
  /** One of each new model, out of sight, for the one frame that builds their shaders. */
  private readonly trying: Rig[] = []
  private tried = false

  constructor(private readonly scene: THREE.Scene, tier: TierSettings) {
    this.entity = new EntityFigure(tier)
    this.castShadow = tier.shadows !== 'none'
    const parts = {
      body: new THREE.CapsuleGeometry(0.23, 0.96, 6, 14),
      head: new THREE.SphereGeometry(0.13, 14, 10),
      // Its tip is at the lens and it opens toward −z.
      cone: new THREE.ConeGeometry(CONE_LENGTH * Math.tan((19 * Math.PI) / 180), CONE_LENGTH, 40, 8, true)
        .translate(0, -CONE_LENGTH / 2, 0)
        .rotateX(Math.PI / 2),
      lens: new THREE.SphereGeometry(0.035, 8, 6),
    }
    const cloth = new THREE.MeshStandardNodeMaterial({ color: 0x1b1f22, roughness: 1 })
    const beam = beamMaterial()
    const glass = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(0xfff1dc).multiplyScalar(5) })
    this.figures = Array.from({ length: MAX_PLAYERS }, () => new PlayerFigure(parts, cloth, beam, glass))
    scene.add(this.entity.group, ...this.figures.map((f) => f.group), ...this.fallen.map((f) => f.torch.group))
  }

  /**
   * Shows one of everything ahead of the camera, for the frames that are drawn before the game is. Their shaders get
   * built then, instead of holding up the first frame in which the entity is seen.
   */
  rehearse(ahead: Vec2): void {
    const at = { x: ahead.x, z: ahead.z, yaw: 0, floor: 0 }
    this.entity.update({ ...at, state: 0, feeding: false }, null, 0, FADE_MS)
    this.setPlayers([{ ...at, id: 0, flags: PF_ALIVE | PF_FLASHLIGHT, pitch: 0, grabs: 0, struggle: 0, struggleLeft: 0 }], 0, null, 0)
    this.fallen[0]!.torch.set(ahead, 0, 1)
  }

  /**
   * Call every frame, after the lights' `update` and before `setPlayers` and `setEntity`: moves whoever has been
   * caught and what they dropped. `ghost` is the entity as this client has it now; `seeing` is whether this client's
   * own catch scene is on, which has a torch of its own and shows no other. No catches at all puts everything back.
   */
  stageCatches(
    catches: readonly Catch[], now: number, ghost: Vec2 | null, seeing: boolean,
    lights: Pick<MallLights, 'lend' | 'spare'>, blocked: (at: Vec2) => boolean,
  ): void {
    this.now = now
    if (catches !== this.catches) {
      this.catches = catches
      // Also whatever `rehearse` showed.
      for (const f of this.fallen) {
        if (f.of && !catches.includes(f.of)) f.clear()
        else if (!f.of) f.torch.set(f.at, 0, 0)
      }
      // Cut short, it does not play the rest.
      if (this.lunge && !catches.includes(this.lunge)) this.entity.vanish()
      for (const c of catches) {
        const f = this.fallen[c.player]!
        if (f.of !== c) f.start(c, this.figures[c.player]!.where(this.drawn) ? this.drawn : c, this.entity, blocked)
      }
    }
    this.lunge = null
    this.showing = false
    let glow: Fallen | null = null
    for (let i = 0; i < catches.length; i++) {
      const c = catches[i]!
      const f = this.fallen[c.player]!
      const t = now - c.since
      // The newest has the entity: it cannot be in two places.
      if (!c.own && c.ghost && ghostClip(t)) this.lunge = c
      this.showing ||= !c.own && c.ghost !== null && t < ONLOOK_MS.seen
      // From the floor, another's torch failing close by would have the whole picture flash.
      f.update(t, ghost, this.entity, seeing)
      if (f.level > 0 && (!glow || c.since > glow.of!.since)) glow = f
    }
    lights.spare(glow !== null)
    if (glow) lights.lend(glow.torch.group.position, glow.torch.yaw, glow.level)
  }

  /** Swaps the plain figures for those `lib` has, between two frames. */
  adopt(lib: AssetLibrary): void {
    const entity = modelOf(lib, 'entity')
    const hands = modelOf(lib, 'hands')
    this.playerModel = modelOf(lib, 'player')
    if (entity) this.entity.wear(entity)
    if (hands) {
      const lamps: THREE.Light[] = []
      this.scene.traverse((o) => {
        if (o instanceof THREE.Light && o.name !== 'flashlight') lamps.push(o)
      })
      this.hands = new Hands(hands, lamps)
    }
    // Better a hitch now than when someone first comes round a corner.
    if (this.playerModel) this.tryOut(this.playerModel)
    if (entity) this.tryOut(entity, this.entity.skin)
  }

  private tryOut(model: Model, material?: THREE.Material): void {
    const rig = new Rig(model.root, model.clips)
    dress(rig.root, this.castShadow, material)
    rig.root.traverse((o) => (o.frustumCulled = false))
    rig.root.position.y = -20
    this.scene.add(rig.root)
    this.trying.push(rig)
    this.tried = false
  }

  /** The player's own hand, before `camera`; `shown` while they see through their own eyes. */
  setHands(camera: THREE.Object3D, shown: boolean, on: boolean, dtMs: number): void {
    this.hands?.update(camera, shown, on, dtMs)
  }

  /** `hidden` is the player whose eyes the camera is in. `ghost` is what holds whoever is held. */
  setPlayers(players: readonly PlayerSnap[], phase: number, hidden: number | null, dtMs: number, ghost: Vec2 | null = null): void {
    const held = this.holds(players)
    this.struggler.update(held, ghost, this.entity, dtMs, settings.reduceIntensity)
    // They have been drawn once by the second time this is called.
    if (this.tried) while (this.trying.length) this.trying.pop()!.dispose()
    this.tried = true
    for (let id = 0; id < this.figures.length; id++) {
      const figure = this.figures[id]!
      const p = this.find(players, id)
      const down = this.fallen[id]!
      if (!p) figure.leave()
      else if (id !== hidden && down.lying) figure.fall(down, this.playerModel, this.castShadow, dtMs)
      else if (p === held && ghost && id !== hidden) figure.fall(this.struggler, this.playerModel, this.castShadow, dtMs)
      else if (id === hidden || !isPresent(p.flags, phase)) figure.hide()
      else figure.update(p, this.playerModel, this.castShadow, dtMs)
    }
  }

  private find(players: readonly PlayerSnap[], id: number): PlayerSnap | null {
    for (let i = 0; i < players.length; i++) if (players[i]!.id === id) return players[i]!
    return null
  }

  private holds(players: readonly PlayerSnap[]): PlayerSnap | null {
    for (let i = 0; i < players.length; i++) if (players[i]!.flags & PF_HELD) return players[i]!
    return null
  }

  /** It looks at whoever is nearest to it: one of `players` still in the mall, or `me` when that is given. */
  setEntity(snap: EntitySnap | null, players: readonly PlayerSnap[], me: Vec2 | null, timeMs: number, dtMs: number): void {
    let best = Infinity
    if (snap) {
      if (me) best = this.consider(me, snap, best)
      for (let i = 0; i < players.length; i++) if (players[i]!.flags & PF_ALIVE) best = this.consider(players[i]!, snap, best)
    }
    const c = this.lunge
    if (c && snap) {
      const t = this.now - c.since
      this.moment.at = ghostTime(t)
      this.entity.play(ghostClip(t)!, this.moment)
      this.entity.face(c)
    } else if (snap?.state === ENTITY_HOLDING) {
      const held = this.holds(players)
      this.moment.at = holdTime(timeMs)
      this.entity.play('kill', this.moment)
      if (held) this.entity.face(held)
    }
    this.entity.update(snap, best < Infinity ? this.prey : null, timeMs, dtMs)
  }

  /** Frees what the scene may not hold at the moment. */
  dispose(): void {
    for (const rig of this.trying) rig.dispose()
    for (const figure of this.figures) figure.leave()
    this.entity.dispose()
    this.hands?.dispose()
    for (const f of this.fallen) f.torch.dispose()
  }

  /** Makes `p` the prey if it is nearer than `best`, and returns the distance that is now the least. */
  private consider(p: Vec2, entity: Vec2, best: number): number {
    const d = Math.hypot(p.x - entity.x, p.z - entity.z)
    if (d >= best) return best
    this.prey.x = p.x
    this.prey.z = p.z
    return d
  }
}
