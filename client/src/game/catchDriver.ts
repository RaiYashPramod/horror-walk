// Plays the catch scene: a clock, and everything that `catchPose` has a say in. Whatever ends it puts all of it back.
import { Vector3, type FogExp2, type PerspectiveCamera, type Scene } from 'three/webgpu'
import type { OneShot } from '../audio/engine'
import { FloorShot, LensCanvas, type Lens } from '../render/blood'
import type { EntityFigure } from '../render/entityFigure'
import type { MallLights } from '../render/lights'
import type { Post } from '../render/post'
import type { EntitySnap } from '../net/codec'
import { setVignette } from '../ui/overlay'
import { aim, CATCH_MS, catchPose, holdPose, newPose, openSide, roomiest, type CatchStart } from './catchScene'
import { settings } from './settings'

export interface Stagehands {
  scene: Scene
  camera: PerspectiveCamera
  entity: Pick<EntityFigure, 'play' | 'update' | 'facePoint' | 'mouthPoint' | 'closeUp' | 'vanish'>
  lights: Pick<MallLights, 'setPower' | 'layFlashlight'>
  post: Pick<Post, 'setDark' | 'lens'>
  setBlack: (level: number) => void
  /** `into` seconds of it are over already. */
  play: (sound: OneShot, at?: undefined, into?: number) => void
  /**
   * Whoever hides is caught with a curtain before their eyes, and its face would come up on the other side of that. So
   * for as long as the scene plays nothing hangs there.
   */
  showCover: (shown: boolean) => void
  /** Whether nobody could stand at a place in the scene. */
  blocked: (at: { x: number; z: number }) => boolean
  /** Milliseconds, never going back. */
  clock?: () => number
}

/** Where the player's eyes are and, if that is known, it stands, both in the scene; and where the player looks. */
export interface Caught { eye: Vector3; yaw: number; ghost: Vector3 | null }

/** Its face comes within a hand's breadth, and its hands closer still. */
const NEAR = 0.02
/** Per metre. Beyond arm's length nothing is left, not even of a lamp. */
const DARK_DENSITY = 1.1
const HAZE_LEFT = 0.28
/** A slower first frame than this is made up for, up to `GRACE_MS`: the face is what the player must not miss. */
const HITCH_MS = 100
const GRACE_MS = 1000
/** How far the camera is behind the face it follows. */
const LAG_MS = 45
/** How soon a press is over in the picture. */
const KICK_MS = 80
/** The state in which it walks off. */
const WANDERS = 1

const units = (yaw: number) => Math.round((yaw / (2 * Math.PI)) * 65536) & 0xffff

export class CatchScene {
  private readonly clock: () => number
  private readonly floor = new FloorShot()
  /** Stands in where the picture cannot have blood of its own. */
  private readonly canvas = new LensCanvas()
  private lens: Lens = this.canvas
  private readonly pose = newPose()
  private readonly origin: CatchStart = { eye: new Vector3(), yaw: 0, floorYaw: 0, side: 1, floorY: 0, seed: 1 }
  private readonly snap: EntitySnap = { state: 0, floor: 0, x: 0, z: 0, yaw: 0, feeding: false }
  private readonly normal = { fov: 75, near: 0.05, density: 0 }
  private readonly face = new Vector3()
  private readonly mouth = new Vector3()
  /** From where its face should be to where the camera thinks it is, and to where it was at first. */
  private readonly drift = new Vector3()
  private readonly offset = new Vector3()
  private readonly moment = { at: 0 }
  private cued: number | null = null
  private from = 0
  private last = 0
  private soft = false
  private playing = false
  /** It has hold of somebody, and what follows is not known yet. */
  private holding = false
  private kick = 0
  private fresh = false
  /** How many frames of it have been set up, and by how much its clock has been put back. */
  private frames = 0
  private grace = 0
  private seed = 1
  private after: () => void = () => {}

  constructor(private readonly on: Stagehands) {
    this.clock = on.clock ?? (() => performance.now())
    this.floor.hide()
    on.scene.add(this.floor.group)
    this.canvas.grow(this.seed)
  }

  get active(): boolean {
    return this.playing
  }

  /** `since` of the last catch that was cued, once it has been shown to its end. */
  get shown(): number | null {
    return this.playing ? null : this.cued
  }

  /** Everything the scene adds to the picture, ahead of the camera, for the frames drawn before the game is. */
  rehearse(at: Vector3): void {
    const { blood, torch } = this.pose
    blood.poolPos.copy(at).setY(0)
    blood.pool = 1
    torch.pos.copy(at).setY(0.04)
    this.floor.place(blood, torch)
  }

  /** Call once those are drawn. */
  rehearsed(): void {
    this.floor.hide()
    this.on.post.lens?.grow(this.seed)
  }

  /**
   * Plays the catch that the director staged at `since`, or none. The same catch never plays twice, and one that is
   * no longer staged ends at once. `after` is called once, whatever ends the scene.
   */
  cue(since: number | null, from: () => Caught, after: () => void): void {
    if (since === null) this.finish()
    else if (since !== this.cued) {
      this.cued = since
      this.start(from(), after)
    }
  }

  /** Whether it has hold of the player on the screen, or of whom they watch. */
  get held(): boolean {
    return this.holding
  }

  /** It takes hold. The same picture as the catch begins with, but it stays there until `letGo`, or until they are caught. */
  hold(from: Caught): void {
    if (this.playing || this.holding) return
    this.soft = settings.reduceIntensity
    this.on.play(this.soft ? 'grabSoft' : 'grab')
    this.from = this.last = this.clock()
    this.holding = this.fresh = true
    this.kick = 0
    this.compose(from)
  }

  /** They have pressed. */
  strain(): void {
    this.kick = 1
    this.on.play(settings.reduceIntensity ? 'strainSoft' : 'strain')
  }

  /** It no longer has hold of them. Puts everything back. */
  letGo(): void {
    if (!this.holding) return
    this.holding = false
    this.restore()
  }

  /** Sets up this frame while it holds somebody, `gone` 0..1 of whose time is over. */
  holdFrame(gone: number): void {
    if (!this.holding) return
    const now = this.clock()
    const dt = now - this.last
    this.kick *= Math.exp(-dt / KICK_MS)
    holdPose(now - this.from, gone, this.kick, this.origin, this.soft, this.pose)
    this.poseGhost(dt)
    this.last = now
    this.placeCamera()
    this.light()
    setVignette(this.pose.vignette, false)
    this.on.setBlack(this.pose.black)
  }

  /** While one scene plays, another does not start. */
  start(caught: Caught, after: () => void): void {
    if (this.playing) return
    this.letGo()
    // The sound first: it can bear waiting least, and the picture then counts from the same instant.
    this.soft = settings.reduceIntensity
    this.on.play(this.soft ? 'catchStingSoft' : 'catchSting')
    this.from = this.last = this.clock()
    this.playing = this.fresh = true
    this.frames = this.grace = 0
    this.after = after
    this.compose(caught)
    this.pickLens()
    if (!this.soft) this.canvas.prepare()
  }

  /** Remembers how everything was, and works out where it all goes. */
  private compose({ eye, yaw, ghost }: Caught): void {
    const { origin, normal } = this
    const { camera, scene, entity } = this.on
    origin.eye.copy(eye)
    const far = ghost ? Math.hypot(ghost.x - eye.x, ghost.z - eye.z) : 0
    origin.yaw = far > 0.05 ? Math.atan2(ghost!.x - eye.x, eye.z - ghost!.z) : yaw
    origin.floorYaw = roomiest(eye, origin.yaw, this.on.blocked)
    if (!ghost) origin.yaw = origin.floorYaw
    origin.side = openSide(eye, origin.floorYaw, this.on.blocked)
    origin.seed = this.seed
    normal.fov = camera.fov
    normal.near = camera.near
    normal.density = (scene.fog as FogExp2 | null)?.density ?? 0
    entity.closeUp(1)
    this.on.showCover(false)
  }

  /** Sets up this frame, if a scene is playing. False if not, or if it is over by now. */
  frame(): boolean {
    if (!this.playing) return false
    const now = this.clock()
    this.waitForPicture(now)
    const t = Math.max(now - this.from, 0)
    if (t >= CATCH_MS.end) {
      this.end()
      return false
    }
    const { on, pose } = this
    catchPose(t, this.origin, this.soft, pose)
    this.poseGhost(now - this.last)
    this.last = now
    this.placeCamera()
    this.light()
    this.pickLens()
    this.lens.show(pose.blood.splat, pose.blood.run)
    this.floor.place(pose.blood, pose.torch)
    setVignette(pose.vignette, !this.soft)
    on.setBlack(pose.black)
    return true
  }

  /** Ends it, at its time or before. */
  end(): void {
    this.letGo()
    this.finish()
  }

  private finish(): void {
    if (!this.playing) return
    this.playing = false
    this.lens.show(0, 0)
    this.floor.hide()
    this.restore()
    this.on.play('catchOver')
    // The next one's blood, now that nobody is waiting for a frame.
    this.lens.grow(++this.seed)
    this.after()
  }

  private restore(): void {
    const { camera, entity, lights, post, scene } = this.on
    camera.fov = this.normal.fov
    camera.near = this.normal.near
    camera.updateProjectionMatrix()
    if (scene.fog) (scene.fog as FogExp2).density = this.normal.density
    lights.setPower(1)
    post.setDark(0)
    entity.closeUp(0)
    // It fades in again where it really is.
    entity.vanish()
    setVignette(0)
    this.on.setBlack(0)
    this.on.showCover(true)
  }

  dispose(): void {
    this.end()
    this.canvas.dispose()
  }

  /**
   * The scene begins with the first picture of it, not with the verdict, so whatever the first two frames lose is put
   * back on its clock. The rest of its sound is timed only then.
   */
  private waitForPicture(now: number): void {
    if (this.frames++ > 1) return
    const lost = now - this.from
    if (lost > HITCH_MS) {
      const back = Math.min(lost, GRACE_MS - this.grace)
      this.grace += back
      this.from += back
    }
    if (this.frames === 2) this.on.play('catchRest', undefined, (now - this.from) / 1000)
  }

  /** The pass can fail and be gone at any time. */
  private pickLens(): void {
    const lens = this.on.post.lens ?? this.canvas
    if (lens === this.lens) return
    this.lens.show(0, 0)
    this.lens = lens
    lens.grow(this.seed)
  }

  /** Its clip is set to the time of the scene, not moved on by the frame, so that a late frame finds it where it should be. */
  private poseGhost(dtMs: number): void {
    const { pose: { ghost }, snap, drift, face, mouth } = this
    const { entity } = this.on
    snap.x = ghost.pos.x
    snap.z = -ghost.pos.z
    snap.yaw = units(ghost.yaw)
    snap.state = WANDERS
    if (ghost.clip === 'glide') entity.update(snap, null, this.last, dtMs)
    else {
      this.moment.at = ghost.time
      entity.play(ghost.clip, this.moment)
      entity.update(snap, null, this.last, 0)
    }
    entity.closeUp(ghost.closeUp)
    // Followed a little late, so that the face shakes in the picture and not the mall behind it.
    entity.facePoint(face).add(entity.mouthPoint(mouth)).multiplyScalar(0.5).sub(this.pose.look)
    if (this.fresh) this.offset.copy(face)
    drift.lerp(face, this.fresh ? 1 : 1 - Math.exp(-dtMs / LAG_MS))
    this.fresh = false
  }

  private placeCamera(): void {
    const { pose, drift, offset, face } = this
    const { camera } = this.on
    if (pose.follow > 0) {
      // The plain figure's face is elsewhere than the model's.
      pose.camPos.addScaledVector(offset, pose.follow)
      face.copy(pose.look).addScaledVector(drift, pose.follow)
      aim(pose.camPos, face, pose.wrench, pose.roll, pose.camQuat)
    }
    camera.position.copy(pose.camPos)
    camera.quaternion.copy(pose.camQuat)
    camera.fov = pose.fov
    camera.near = NEAR
    camera.updateProjectionMatrix()
  }

  private light(): void {
    const { pose: { dark, torch } } = this
    const { lights, post, scene } = this.on
    lights.setPower(1 - dark)
    lights.layFlashlight(torch.pos, torch.yaw, torch.lit, torch.pitch)
    // Seen from the floor the beam would be a wall of haze, and give away that its light comes from above the torch.
    post.setDark(1 - HAZE_LEFT * (1 - dark))
    if (scene.fog) (scene.fog as FogExp2).density = this.normal.density + (DARK_DENSITY - this.normal.density) * dark ** 3
  }
}
