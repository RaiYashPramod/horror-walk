// What hunts them: plain shapes until its model arrives, and for good if that does not.
import { materialColor, normalView, positionGeometry, positionView, positionViewDirection, smoothstep, uniform, vec3, vertexColor } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { ENTITY_FEEDING, ENTITY_HOLDING, ENTITY_HUNT, ENTITY_STUNNED, ENTITY_WINDED, type EntitySnap, yawToRad } from '../net/codec'
import type { Vec2 } from '../sim/types'
import { toScene } from './coords'
import { boneOf, clamp, dress, JUMP, type Model, mountOn, onActorLayer, Rig, settle, wrap } from './rig'
import type { TierSettings } from './tiers'

export const FADE_MS = 300

const SKIN = 0x010202
const EYE_RADIUS = 0.011
/** Where its brow ends, in metres up the model. */
const CROWN = 2.415
/** As `TierSettings.entityRim`, but only within arm's length, for the tiers that have none. */
const CLOSE_RIM = 0.06
/** Metres from the middle of its face: up close, and at most, when far away the eyes are drawn larger than they are. */
const EYE_APART = 0.034
const EYE_APART_MAX = 0.07
/** Larger than this, 15 cm, they would no longer pass for eyes. */
const EYE_SCALE_MAX = 7

/** Steps `now` toward `to`, covering 0..1 in `FADE_MS`. */
export function fadeStep(now: number, to: 0 | 1, dtMs: number): number {
  return to ? Math.min(now + dtMs / FADE_MS, 1) : Math.max(now - dtMs / FADE_MS, 0)
}

/**
 * How much larger than life to draw the entity's eyes, so that they cover `minPx` pixels at `distance` metres.
 * `focalPx` is as in `MallRenderer`. Never below 1: up close they are as they are.
 */
export function eyeScale(distance: number, focalPx: number, minPx: number): number {
  return clamp((minPx * distance) / (2 * EYE_RADIUS * focalPx), 1, EYE_SCALE_MAX)
}

/** `state` and `feeding` are as in `EntitySnap`. */
export function entityClip(state: number, feeding: boolean): string {
  if (feeding || state === ENTITY_FEEDING) return 'feed'
  if (state === ENTITY_HUNT || state === ENTITY_WINDED) return 'stalk'
  if (state === ENTITY_HOLDING) return 'kill'
  return state === 1 || state === 2 || state === 4 ? 'glide' : 'idle'
}

/** How fast it goes through its clip: in a charge, and with no breath left. */
export function entityPace(state: number): number {
  return state === ENTITY_HUNT ? 1.15 : state === ENTITY_WINDED ? 0.55 : 1
}

/** Radians it is bent over by, heaving for breath or reeling, at `timeMs`. */
export function entityStoop(state: number, timeMs: number): number {
  if (state === ENTITY_WINDED) return 0.3 + 0.06 * Math.sin(timeMs / 270)
  if (state === ENTITY_STUNNED) return 0.42 + 0.05 * Math.sin(timeMs / 200)
  return state === ENTITY_HUNT ? 0.1 : 0
}
const STOOP_MS = 350

/** Seconds into `kill` at which it has hold of somebody and has not hurt them yet, `timeMs` being any clock. */
export const holdTime = (timeMs: number): number => 0.3 + 0.08 * Math.sin(timeMs / 150)

/** What it does once, for the scene in which it catches somebody. */
export type EntityShot = 'reach' | 'scream' | 'kill'
const SHOTS: readonly EntityShot[] = ['reach', 'scream', 'kill']

/** Where the hands of `kill` are, in metres before the figure and above its floor. */
export interface Grip { ahead: number; up: number }
const GRIP_FPS = 30

/**
 * 2.6 m of almost nothing: unlit, so that it only ever shows as a hole in the haze with two eyes in it. Where there is
 * no haze, the faintest cold edge takes its place.
 */
export class EntityFigure {
  readonly group = new THREE.Group()
  /** The plain shapes, while there is no `rig`. */
  private readonly head = new THREE.Group()
  private readonly arms: THREE.Mesh[]
  private readonly upper = new THREE.Group()
  private readonly eyes = new THREE.Group()
  private mouth: THREE.Object3D = new THREE.Group()
  private readonly eyeballs: THREE.Mesh[]
  readonly skin = new THREE.MeshBasicNodeMaterial({ color: SKIN, transparent: true })
  private readonly glow = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(0xdfe8cf).multiplyScalar(1.1), transparent: true })
  private readonly last = { x: 0, z: 0, yaw: 0 }
  private fade = 0
  private reach = 0
  private rig: Rig | null = null
  /** The bone its gaze turns, which no clip does, and how that stands in its neck and in the figure when at rest. */
  private look: THREE.Object3D | null = null
  private readonly lookRest = new THREE.Quaternion()
  private readonly lookAxes = new THREE.Quaternion()
  /** Radians, as `rotation.y` and `rotation.x` of something that faces −z. */
  private turn = 0
  private nod = 0
  /** Where those are going. */
  private readonly goal = { turn: 0, nod: 0 }
  /** What it does instead of what its state says, for how much longer, and whether that starts with this frame. */
  private shot: EntityShot = 'reach'
  private shotMs = 0
  private cut = false
  private stoop = 0
  private toward: Vec2 | null = null
  /** `ahead` and `up` of the hands, every frame of `kill`. */
  private grips: number[] = []
  private readonly near = uniform(0)
  private readonly gaze = new THREE.Quaternion()
  private readonly angles = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly inverse = new THREE.Quaternion()

  constructor(private readonly tier: Pick<TierSettings, 'entityEyePx' | 'entityRim' | 'shadows'>) {
    this.group.name = 'entity'
    const { r, g, b } = this.skin.color
    const away = positionView.length()
    const toward = normalView.dot(positionViewDirection)
    const facing = toward.saturate()
    // Fainter up close, where the figure is large enough to make out. With haze to show it, it needs an edge only
    // there: held in front of its face, one would otherwise see nothing but eyes.
    const strength = tier.entityRim
      ? smoothstep(2, 10, away).mix(0.35, 1).mul(tier.entityRim)
      : smoothstep(1, 2.5, away).oneMinus().mul(CLOSE_RIM)
    const edge = vec3(0.6, 0.95, 1)
    // Its bare skull and the knot of hair would make a hat of themselves. That close, there is only a face.
    const crown = smoothstep(CROWN, CROWN + 0.035, positionGeometry.y).mul(this.near).oneMinus()
    const lit = edge.mul(facing.oneMinus().pow(2)).mul(strength).add(edge.mul(this.features(toward)).mul(this.near))
    this.skin.colorNode = vec3(r, g, b).add(lit.mul(crown))
    // Points of light from afar; up close, dimming toward their edges, lest they look like buttons.
    const bead = smoothstep(1, 3, away).mix(facing.pow(4), 1)
    // Closer still, a pinprick with a glimmer round it: a whole ball would look like a toy's.
    const stare = smoothstep(0.9, 0.98, facing).mul(2.2).add(facing.pow(5).mul(0.16))
    this.glow.colorNode = materialColor.mul(this.near.mix(bead, stare))
    const part = (geometry: THREE.BufferGeometry, x: number, y: number, z: number, parent: THREE.Object3D) => {
      const mesh = new THREE.Mesh(geometry, this.skin)
      mesh.position.set(x, y, z)
      parent.add(mesh)
      return mesh
    }
    // A robe down to the floor with no feet, then a torso hardly wider than the neck above it.
    part(new THREE.CylinderGeometry(0.1, 0.19, 1.3, 10), 0, 0.65, 0, this.group)
    this.upper.position.y = 1.25
    const torso = part(new THREE.CapsuleGeometry(0.13, 0.75, 4, 10), 0, 0.42, 0, this.upper)
    torso.scale.z = 0.65
    const shoulders = part(new THREE.CapsuleGeometry(0.05, 0.3, 4, 8), 0, 0.82, 0, this.upper)
    shoulders.rotation.z = Math.PI / 2
    part(new THREE.CylinderGeometry(0.03, 0.045, 0.26, 8), 0, 0.98, 0, this.upper)
    this.arms = [-1, 1].map((side) => {
      // Hung from the shoulder, and long enough for the hands to pass the knees.
      const arm = part(new THREE.CylinderGeometry(0.026, 0.014, 1.35, 6).translate(0, -0.675, 0), side * 0.2, 0.82, 0, this.upper)
      arm.rotation.z = side * 0.05
      return arm
    })
    this.head.position.y = 1.08
    part(new THREE.SphereGeometry(1, 12, 10), 0, 0.12, 0, this.head).scale.set(0.085, 0.165, 0.1)
    this.eyeballs = [-1, 1].map((side) => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(EYE_RADIUS, 6, 5), this.glow)
      eye.position.x = side * EYE_APART
      this.eyes.add(eye)
      return eye
    })
    this.eyes.name = 'eyes'
    this.eyes.position.set(0, 0.13, -0.092)
    this.mouth.position.set(0, 0.04, -0.092)
    this.head.add(this.eyes, this.mouth)
    this.upper.add(this.head)
    this.group.add(this.upper)
    onActorLayer(this.group, true)
  }

  /**
   * What `closeUp` adds to its skin, in the model's own terms: `TONES` in characters.py. Every ridge gets a wide edge
   * and a narrow one, stronger where it faces up, or hollows would look just like bumps. `toward` is how much it
   * faces the camera; less than 0 where a hard bent joint turns it away.
   */
  private features(toward: THREE.Node<'float'>): THREE.Node<'float'> {
    const facing = toward.abs()
    const tone = vertexColor()
    // Its hands come so close that the strings would be stripes, and a joint's facets would shine one by one.
    const head = smoothstep(0.9, 0.98, tone.g).max(smoothstep(0.6, 0.7, tone.g).oneMinus())
    const seen = head.max(smoothstep(0, 0.2, toward))
    const away = facing.oneMinus()
    const above = smoothstep(-0.6, 0.7, normalView.y).mul(0.85).add(0.15)
    // Dried-out skin: strings of it, along the head.
    const { x, y, z } = positionGeometry
    const strings = head.mul(x.mul(610).add(y.mul(83).sin().mul(3)).add(z.mul(370)).sin().mul(x.mul(-930).add(y.mul(140).sin().mul(2)).add(z.mul(210)).sin()))
    const ridge = away.pow(2).mul(0.16).add(away.pow(6).mul(0.5)).mul(above).mul(strings.mul(0.45).add(0.8))
    // What is pale shows from the front as well: teeth, and the palms of its hands.
    const pale = tone.g.oneMinus().mul(facing.pow(2).mul(0.34).add(0.06)).mul(above.mul(0.5).add(0.5)).mul(strings.mul(0.3).add(0.9))
    return ridge.mul(tone.r).add(pale).mul(seen)
  }

  /** Changes the plain shapes for the model, in the same place and as far faded in. */
  wear({ root, clips }: Model): void {
    const rig = new Rig(root, clips, SHOTS)
    dress(rig.root, this.tier.shadows !== 'none', this.skin)
    const look = boneOf(rig.root, 'look')
    if (look) {
      this.look = look
      this.lookRest.copy(look.quaternion)
      look.getWorldQuaternion(this.lookAxes)
    }
    const face = boneOf(rig.root, 'eyes')
    if (face) mountOn(face).add(this.eyes)
    this.eyes.position.set(0, 0, 0)
    this.mouth = boneOf(rig.root, 'mouth') ?? this.eyes
    for (const part of [...this.group.children]) {
      this.group.remove(part)
      part.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose()
      })
    }
    this.group.add(rig.root)
    this.rig = rig
    this.grips = measureGrip(root, clips)
  }

  /**
   * Where the clip `kill` holds somebody `seconds` into it, as the model has it. False for the plain shapes, which
   * hold nobody.
   */
  grip(seconds: number, out: Grip): boolean {
    const last = this.grips.length / 2 - 1
    if (last < 0) return false
    const at = clamp(seconds * GRIP_FPS, 0, last)
    const i = Math.min(Math.floor(at), last - 1)
    const k = at - i
    out.ahead = this.grips[2 * i]! * (1 - k) + this.grips[2 * i + 2]! * k
    out.up = this.grips[2 * i + 1]! * (1 - k) + this.grips[2 * i + 3]! * k
    return true
  }

  /** Turns it to `at` for the next `update`, whatever way the snapshot has it facing. */
  face(at: Vec2): void {
    this.toward = at
  }

  /**
   * Does something once, from `at` seconds into it and without a blend, so that the very next frame shows it. Then it
   * does what its state says again.
   */
  play(clip: EntityShot, { at = 0 }: { at?: number } = {}): void {
    if (!this.rig) return
    this.rig.play(clip, true, at)
    this.shot = clip
    this.shotMs = this.rig.left * 1000
    this.cut = true
    this.fade = 1
  }

  /** 0..1: how far its features come out of the dark, for the scene that shows its face. At 0 it is as in the mall. */
  closeUp(amount: number): void {
    this.near.value = clamp(amount, 0, 1)
  }

  /** Between its eyes, in the scene, as it stood at the last `update`. */
  facePoint(out: THREE.Vector3): THREE.Vector3 {
    return this.eyes.getWorldPosition(out)
  }

  /** The middle of its mouth when that is open, likewise. */
  mouthPoint(out: THREE.Vector3): THREE.Vector3 {
    return this.mouth.getWorldPosition(out)
  }

  /** Gone at once, without fading, and with it whatever `closeUp` brought out. */
  vanish(): void {
    this.closeUp(0)
    this.fade = 0
    this.shotMs = 0
    this.toward = null
    this.group.visible = false
  }

  /** `prey` is whom it looks at. With no `snap` it fades out where it was last seen. */
  update(snap: EntitySnap | null, prey: Vec2 | null, timeMs: number, dtMs: number): void {
    const { last, group } = this
    const unseen = this.fade === 0
    this.shotMs = Math.max(this.shotMs - dtMs, 0)
    const jumped = snap !== null && Math.hypot(snap.x - last.x, snap.z - last.z) > JUMP
    if (snap) {
      last.x = snap.x
      last.z = snap.z
      last.yaw = yawToRad(snap.yaw)
      if (this.toward) last.yaw = Math.atan2(this.toward.x - snap.x, this.toward.z - snap.z)
    }
    this.toward = null
    this.fade = fadeStep(this.fade, snap ? 1 : 0, dtMs)
    group.visible = this.fade > 0
    if (!group.visible) return
    this.skin.opacity = this.glow.opacity = this.fade

    toScene(last, 0, group.position)
    // Modelled facing −z, which is where a camera at yaw 0 looks too.
    group.rotation.y = -last.yaw
    if (this.rig) this.poseRig(this.rig, snap, prey, timeMs, dtMs, unseen || jumped)
    else this.posePlain(snap, prey, timeMs, dtMs)
  }

  /** `anew` is whether it was not here a moment ago. */
  private poseRig(rig: Rig, snap: EntitySnap | null, prey: Vec2 | null, timeMs: number, dtMs: number, anew: boolean): void {
    const shot = this.shotMs > 0 ? this.shot : null
    const clip = shot ?? (snap && entityClip(snap.state, snap.feeding))
    if (clip) rig.play(clip)
    rig.pace(shot || !snap ? 1 : entityPace(snap.state))
    const cut = this.cut
    this.cut = false
    anew ||= cut
    if (anew) rig.snap()
    const stoop = shot || !snap ? 0 : entityStoop(snap.state, timeMs)
    // Its close shots are measured for a figure that stands up straight.
    this.stoop += (stoop - this.stoop) * (anew || shot ? 1 : settle(dtMs, STOOP_MS))
    rig.root.rotation.x = -this.stoop
    // A clip that `play` has just set to its time stays there for this frame.
    rig.update(cut ? 0 : dtMs)
    if (!this.look) return
    // Bent over what it eats, it has eyes for nothing else.
    this.aim(clip === 'feed' ? null : prey)
    // Someone held at arm's length is looked in the face. The closer shots aim the head themselves: whoever they are
    // for is straight ahead, no matter who else stands nearer.
    const aimed = shot === 'scream' || shot === 'kill'
    const nod = aimed ? 0 : shot ? Math.max(this.goal.nod, -0.25) : this.goal.nod
    const k = anew ? 1 : settle(dtMs, 900)
    this.turn += ((aimed ? 0 : this.goal.turn) - this.turn) * k
    this.nod += (nod - this.nod) * k
    // On top of the clip's own nodding and tilting, which moves the bone after this one.
    this.gaze.setFromEuler(this.angles.set(this.nod, this.turn, 0))
    this.gaze.premultiply(this.inverse.copy(this.lookAxes).invert()).multiply(this.lookAxes)
    this.look.quaternion.copy(this.lookRest).multiply(this.gaze)
  }

  /** Sets `goal` to where its head has to turn to face `prey`. */
  private aim(prey: Vec2 | null): void {
    const { goal, last } = this
    goal.turn = goal.nod = 0
    if (!prey) return
    const dx = prey.x - last.x
    const dz = prey.z - last.z
    goal.turn = clamp(-wrap(Math.atan2(dx, dz) - last.yaw), -1.5, 1.5)
    goal.nod = clamp(Math.atan2(-0.9, Math.hypot(dx, dz)), -0.9, 0)
  }

  private posePlain(snap: EntitySnap | null, prey: Vec2 | null, timeMs: number, dtMs: number): void {
    const t = timeMs / 1000
    this.upper.rotation.z = 0.035 * Math.sin(t * 0.9) + 0.012 * Math.sin(t * 2.3)
    this.reach += ((snap && (snap.state === ENTITY_HUNT || snap.state === ENTITY_HOLDING || snap.feeding) ? 1 : 0) - this.reach) * settle(dtMs, 600)
    this.stoop += ((snap ? entityStoop(snap.state, timeMs) : 0) - this.stoop) * settle(dtMs, STOOP_MS)
    this.upper.rotation.x = -0.06 - (snap?.feeding ? 0.5 : 0.12) * this.reach - this.stoop
    for (let i = 0; i < this.arms.length; i++) this.arms[i]!.rotation.x = 0.05 * Math.sin(t * 0.7 + i * 2) + 1.15 * this.reach

    this.aim(prey)
    const { turn, nod } = this.goal
    const k = settle(dtMs, 900)
    this.head.rotation.y += (turn - this.head.rotation.y) * k
    this.head.rotation.x += (nod - this.upper.rotation.x - this.head.rotation.x) * k
    // Its head hangs to one side.
    this.head.rotation.z = 0.12 + 0.05 * Math.sin(t * 0.5)
  }

  /** Keeps the eyes visible from `eye`, the camera's scene position. Call after `update`. */
  sizeEyes(eye: THREE.Vector3, focalPx: number): void {
    const { position } = this.group
    const dx = eye.x - position.x
    const dz = eye.z - position.z
    const distance = Math.hypot(dx, dz)
    // Seen from the side or behind they stay small, or they would stick out from behind the head.
    this.eyes.updateWorldMatrix(true, false)
    const axes = this.eyes.matrixWorld.elements
    const facing = (-axes[8]! * dx - axes[10]! * dz) / Math.max(distance, 0.001)
    const scale = 1 + (eyeScale(distance, focalPx, this.tier.entityEyePx) - 1) * clamp(2 * facing, 0, 1)
    // Further apart too, or they would run together.
    const apart = Math.min(EYE_APART * scale, EYE_APART_MAX)
    for (let i = 0; i < this.eyeballs.length; i++) {
      const ball = this.eyeballs[i]!
      ball.scale.setScalar(scale)
      ball.position.x = i ? apart : -apart
    }
  }

  dispose(): void {
    this.closeUp(0)
    this.rig?.dispose()
  }
}

/** On a copy of its own, so that the figure that is shown is left as it is. */
function measureGrip(model: THREE.Object3D, clips: readonly THREE.AnimationClip[]): number[] {
  const kill = clips.find((c) => c.name === 'kill')
  if (!kill) return []
  const rig = new Rig(model, clips, SHOTS)
  const hands = [boneOf(rig.root, 'hand_l'), boneOf(rig.root, 'hand_r')]
  const at = new THREE.Vector3()
  const grips: number[] = []
  for (let frame = 0; frame <= Math.round(kill.duration * GRIP_FPS); frame++) {
    rig.play('kill', true, frame / GRIP_FPS)
    rig.snap()
    rig.update(0)
    rig.root.updateMatrixWorld(true)
    let ahead = 0
    let up = 0
    for (const hand of hands) {
      if (!hand) return []
      hand.getWorldPosition(at)
      // Modelled facing −z.
      ahead -= at.z / hands.length
      up += at.y / hands.length
    }
    grips.push(ahead, up)
  }
  rig.dispose()
  return grips
}
