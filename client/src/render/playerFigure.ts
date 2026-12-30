// The other players, and one's own hand.
import { lights, luminance, materialColor, mix, normalView, uniform, vec3 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { PF_CROUCHED, PF_FLASHLIGHT, pitchToRad, type PlayerSnap, yawToRad } from '../net/codec'
import { CROUCH, SPRINT, type Vec2, WALK } from '../sim/types'
import { toScene } from './coords'
import { boneOf, clamp, dress, JUMP, type Model, onActorLayer, Rig, settle } from './rig'

export const CONE_LENGTH = 7
const CROUCH_SCALE = 0.62
/** Metres the middle of somebody lying down is above the floor. */
const LYING_HEIGHT = 0.14

/** Metres a second, above which a player is taken to walk and to run. */
const WALKS = 0.2
const RUNS = 3
/** What the clips were made for: at these speeds the feet stand still on the ground. */
const PACES: Record<string, number> = { walk: WALK, run: SPRINT, crouch_walk: CROUCH }

/** How much faster than anyone runs they kick when held. */
const KICKS = 1.9
const HANGS = 0.14
const HEAD_HEIGHT = 1.55

/** See `PlayerFigure.fall`. */
export interface Fall { at: Vec2; yaw: number; lift: number; tip: number; kicked: number; fight: number }

export function playerClip(speed: number, crouched: boolean): string {
  if (crouched) return speed > WALKS ? 'crouch_walk' : 'crouch_idle'
  return speed > RUNS ? 'run' : speed > WALKS ? 'walk' : 'idle'
}

/** Someone with a torch in their hand. */
export class PlayerFigure {
  readonly group = new THREE.Group()
  private readonly body = new THREE.Group()
  private readonly torch = new THREE.Group()
  private readonly head: THREE.Object3D
  private height = 1
  private rig: Rig | null = null
  /** Where in the model the light comes out. */
  private lens: THREE.Object3D | null = null
  private readonly last = { x: 0, z: 0 }
  private speed = 0
  private away = true
  private falling = false
  private upright = true

  constructor(parts: { body: THREE.BufferGeometry; head: THREE.BufferGeometry; cone: THREE.BufferGeometry; lens: THREE.BufferGeometry },
    cloth: THREE.Material, beam: THREE.Material, glass: THREE.Material) {
    const body = new THREE.Mesh(parts.body, cloth)
    body.position.y = 0.72
    const head = new THREE.Mesh(parts.head, cloth)
    head.position.y = 1.53
    this.head = head
    this.body.add(body, head)
    onActorLayer(this.body, true)
    this.torch.add(new THREE.Mesh(parts.cone, beam), new THREE.Mesh(parts.lens, glass))
    onActorLayer(this.torch, false)
    this.group.add(this.body, this.torch)
  }

  /** They are in the game, but not to be seen. */
  hide(): void {
    this.group.visible = false
    this.away = true
    this.falling = false
  }

  /** They left. Whoever gets this place next starts afresh. */
  leave(): void {
    this.hide()
    this.rig?.dispose()
    this.rig = this.lens = null
    this.body.visible = true
  }

  /** Where they are drawn, in simulation space, written to `out`; false if they are not. */
  where(out: { x: number; z: number; yaw: number }): boolean {
    const { position, rotation } = this.group
    out.x = position.x
    out.z = -position.z
    out.yaw = -rotation.y
    return !this.away
  }

  /**
   * Caught: held `lift` metres off the floor at `at` facing `yaw` (radians), or gone over backwards by `tip` 0..1
   * until it lies there. For `kicked` seconds they have been kicking, by `fight` 0..1. The torch is no longer in
   * their hand.
   */
  fall({ at, yaw, lift, tip, kicked, fight }: Fall, model: Model | null, castShadow: boolean, dtMs: number): void {
    this.wear(model, castShadow)
    // Out of sight until now, there is no pose to come from.
    const anew = this.away && !this.falling
    this.falling = this.away = true
    this.upright = false
    this.group.visible = true
    this.torch.visible = false
    toScene(at, lift + tip * LYING_HEIGHT, this.group.position)
    this.group.rotation.y = -yaw
    this.body.scale.y = this.head.scale.y = 1
    const whole = this.rig?.root ?? this.body
    const back = 0.09 * fight * Math.sin(8.3 * kicked)
    const aside = 0.14 * fight * Math.sin(11 * kicked)
    // Whoever runs leans forward. Hung by the head they do not, and it is the feet that swing.
    whole.rotation.x = (tip * Math.PI) / 2 + HANGS * Math.min(kicked / 0.3, 1) * (1 - tip) + back
    whole.rotation.z = aside
    whole.position.x = HEAD_HEIGHT * Math.sin(aside)
    whole.position.z = -HEAD_HEIGHT * Math.sin(back)
    if (!this.rig) return
    // Let go of, they go limp: a leg left in mid-kick would stick up from the floor.
    if (tip > 0) this.rig.hold('idle', 0)
    else this.rig.hold('run', KICKS * kicked)
    if (anew) this.rig.snap()
    this.rig.update(dtMs)
  }

  /** `model` is null while there is none, or if there never will be. */
  update(p: PlayerSnap, model: Model | null, castShadow: boolean, dtMs: number): void {
    this.group.visible = true
    this.wear(model, castShadow)
    this.falling = false
    if (!this.upright) this.standUp()
    this.height += ((p.flags & PF_CROUCHED ? CROUCH_SCALE : 1) - this.height) * settle(dtMs, 200)
    toScene(p, 0, this.group.position)
    this.group.rotation.y = -yawToRad(p.yaw)
    this.body.scale.y = this.height
    // Only its height above the ground changes, not its shape.
    this.head.scale.y = 1 / this.height
    this.torch.visible = (p.flags & PF_FLASHLIGHT) !== 0
    this.torch.position.set(0.24, 1.25 * this.height, -0.3)
    this.torch.rotation.x = pitchToRad(p.pitch)
    if (this.rig) this.animate(this.rig, p, dtMs)
    this.away = false
  }

  private standUp(): void {
    this.upright = true
    for (const whole of [this.body, this.rig?.root]) {
      if (!whole) continue
      whole.rotation.x = whole.rotation.z = whole.position.x = whole.position.z = 0
    }
  }

  private wear(model: Model | null, castShadow: boolean): void {
    if (!model || this.rig) return
    this.rig = new Rig(model.root, model.clips)
    this.lens = boneOf(this.rig.root, 'flashlight')
    dress(this.rig.root, castShadow)
    this.group.add(this.rig.root)
    this.body.visible = false
    this.away = true
  }

  private animate(rig: Rig, p: PlayerSnap, dtMs: number): void {
    const { last } = this
    const dx = p.x - last.x
    const dz = p.z - last.z
    const d = Math.hypot(dx, dz)
    last.x = p.x
    last.z = p.z
    const anew = this.away || d > JUMP
    if (anew) this.speed = 0
    else if (dtMs > 0) this.speed += ((1000 * d) / dtMs - this.speed) * settle(dtMs, 100)

    const clip = playerClip(this.speed, (p.flags & PF_CROUCHED) !== 0)
    rig.play(clip)
    const pace = PACES[clip]
    if (pace && d > 0) {
      const yaw = yawToRad(p.yaw)
      const backwards = dx * Math.sin(yaw) + dz * Math.cos(yaw) < -0.5 * d
      rig.pace(clamp(this.speed / pace, 0.6, 1.4) * (backwards ? -1 : 1))
    }
    if (anew) rig.snap()
    rig.update(dtMs)
    // Only the place is the hand's. The beam points where they look, whatever the hand is doing.
    if (this.lens) this.group.worldToLocal(this.lens.getWorldPosition(this.torch.position))
  }
}

/** Nearer than the wall anyone can stand at: made this much smaller around the eye, the hand looks just the same. */
const HANDS_SCALE = 0.4

/** One's own hand with the torch, in front of the camera while the torch is on. */
export class Hands {
  private readonly rig: Rig
  private readonly bounce = uniform(0)
  private readonly material: THREE.MeshStandardNodeMaterial
  private up = false

  /** `lamps` are what lights the hand: all but the torch, which would shine on it from behind and burn it out. */
  constructor({ root, clips }: Model, lamps: THREE.Light[]) {
    this.rig = new Rig(root, clips, ['raise', 'lower'])
    this.material = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 })
    this.material.lightsNode = lights(lamps)
    // What the torch throws back at whoever holds it.
    // It comes from ahead and above, never evenly, or the hand would look like a cut-out.
    const from = normalView.dot(vec3(-0.45, 0.85, 0.28)).saturate().pow(1.5).mul(0.9).add(0.1)
    const drained = mix(materialColor, vec3(luminance(materialColor)), 0.15)
    this.material.emissiveNode = drained.mul(vec3(1, 0.94, 0.84)).mul(from).mul(this.bounce)
    onActorLayer(this.rig.root, false)
    this.rig.root.traverse((o) => {
      if (!(o instanceof THREE.SkinnedMesh)) return
      const { map } = o.material as THREE.MeshStandardMaterial
      this.material.map = map
      o.material = this.material
      o.frustumCulled = false
    })
    this.rig.root.scale.setScalar(HANDS_SCALE)
    this.rig.root.visible = false
  }

  update(camera: THREE.Object3D, shown: boolean, on: boolean, dtMs: number): void {
    const { rig } = this
    if (rig.root.parent !== camera) camera.add(rig.root)
    if (!shown) {
      rig.root.visible = this.up = false
      return
    }
    if (on !== this.up) {
      this.up = on
      rig.play(on ? 'raise' : 'lower', true)
      if (!rig.root.visible) rig.snap()
      rig.root.visible = true
    } else if (rig.done) {
      if (on) rig.play('idle')
      else rig.root.visible = false
    }
    if (!rig.root.visible) return
    this.bounce.value += ((on ? 0.35 : 0) - this.bounce.value) * settle(dtMs, 120)
    rig.update(dtMs)
  }

  dispose(): void {
    this.rig.dispose()
    this.material.dispose()
  }
}
