// Skinned models with bones of their own, and small sums that moving figures share.
import { clone } from 'three/addons/utils/SkeletonUtils.js'
import * as THREE from 'three/webgpu'
import type { AssetLibrary } from './assets'
import { ACTOR_LAYER } from './lights'

export const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
/** The share of the way to go this frame for something that settles in about `ms`. */
export const settle = (dtMs: number, ms: number) => 1 - Math.exp((-3 * dtMs) / ms)
/** The same angle in −π..π. */
export const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI))

export function onActorLayer(root: THREE.Object3D, castShadow: boolean): void {
  root.traverse((o) => {
    o.layers.set(ACTOR_LAYER)
    if (castShadow && o instanceof THREE.Mesh) o.castShadow = true
  })
}

const BLEND_MS = 150
/** After a pause, animation goes on from where it was instead of leaping ahead. */
const MAX_STEP_MS = 100
/** What is always left of a clip that starts late, so that it is seen at all. */
const END_S = 0.001
/** Whoever moves further than this between two frames was put there. Metres. */
export const JUMP = 2

/** The bone of that name. three.js renames bones that share theirs with another rig's, and keeps the original here. */
export function boneOf(root: THREE.Object3D, name: string): THREE.Object3D | null {
  let found: THREE.Object3D | null = null
  root.traverse((o) => {
    if (!found && o.userData.name === name) found = o
  })
  return found
}

/** Something rigged, as `AssetLibrary` has it: the original, never shown itself. */
export interface Model {
  root: THREE.Object3D
  clips: THREE.AnimationClip[]
}

export function modelOf(lib: AssetLibrary, name: string): Model | null {
  const root = lib.scene(name)
  return root && { root, clips: lib.clips(name) }
}

/** A copy of a model with bones of its own, and the clips that move them. */
export class Rig {
  readonly root: THREE.Object3D
  private readonly mixer: THREE.AnimationMixer
  private readonly names: string[]
  private readonly actions: THREE.AnimationAction[]
  /** 0..1 each, before they are scaled to add up to 1. Less than that would let the pose it was modelled in through. */
  private readonly weights: number[]
  private current = -1

  /** Of `clips`, those named in `once` stop at their end. */
  constructor(model: THREE.Object3D, clips: readonly THREE.AnimationClip[], once: readonly string[] = []) {
    this.root = clone(model)
    this.mixer = new THREE.AnimationMixer(this.root)
    this.names = clips.map((clip) => clip.name)
    this.weights = clips.map(() => 0)
    this.actions = clips.map((clip) => {
      const action = this.mixer.clipAction(clip)
      if (once.includes(clip.name)) action.setLoop(THREE.LoopOnce, 1).clampWhenFinished = true
      return action
    })
  }

  /** Seconds into the present clip. */
  get time(): number {
    return this.actions[this.current]?.time ?? 0
  }

  /** Seconds until the present clip ends. */
  get left(): number {
    const action = this.actions[this.current]
    return action ? action.getClip().duration - action.time : 0
  }

  /** Whether the present clip was to play once, and has. */
  get done(): boolean {
    const action = this.actions[this.current]
    return action !== undefined && action.loop === THREE.LoopOnce && action.time >= action.getClip().duration
  }

  /**
   * Blends over to a clip, `at` seconds into it; past its end is just before that. One that is already playing goes on,
   * unless it is to `restart`.
   */
  play(name: string, restart = false, at = 0): void {
    const next = this.names.indexOf(name)
    if (next < 0 || (next === this.current && !restart)) return
    const first = this.current < 0
    this.current = next
    // One that has not faded out yet carries on, if it is a loop.
    if (restart || this.weights[next] === 0 || this.actions[next]!.loop === THREE.LoopOnce) {
      const action = this.actions[next]!.reset().play()
      action.time = clamp(at, 0, action.getClip().duration - END_S)
    }
    if (first) this.snap()
  }

  /** Holds a clip `at` seconds into it, going round as often as that takes, for whoever counts the time themselves. */
  hold(name: string, at: number): void {
    const next = this.names.indexOf(name)
    if (next >= 0) this.play(name, true, at % this.actions[next]!.getClip().duration)
  }

  /** Ends any blend at once. */
  snap(): void {
    for (let i = 0; i < this.weights.length; i++) this.weights[i] = i === this.current ? 1 : 0
  }

  /** How fast the present clip plays; negative is backwards. */
  pace(rate: number): void {
    this.actions[this.current]?.setEffectiveTimeScale(rate)
  }

  update(dtMs: number): void {
    const { weights, actions } = this
    const dt = Math.min(dtMs, MAX_STEP_MS)
    let sum = 0
    for (let i = 0; i < weights.length; i++) {
      weights[i] = i === this.current ? Math.min(weights[i]! + dt / BLEND_MS, 1) : Math.max(weights[i]! - dt / BLEND_MS, 0)
      sum += weights[i]!
    }
    for (let i = 0; i < weights.length; i++) {
      if (weights[i]! > 0) actions[i]!.setEffectiveWeight(weights[i]! / sum)
      else if (i !== this.current) actions[i]!.stop()
    }
    this.mixer.update(dt / 1000)
  }

  dispose(): void {
    this.root.removeFromParent()
    this.mixer.stopAllAction()
    this.mixer.uncacheRoot(this.root)
    this.root.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) o.skeleton.dispose()
    })
  }
}

/** Around anybody, whatever they do with their arms, so that nobody is culled by the pose they were modelled in. */
const REACHABLE = new THREE.Sphere(new THREE.Vector3(0, 1.2, 0), 2.3)

/** `material` replaces the one the model came with. */
export function dress(root: THREE.Object3D, castShadow: boolean, material?: THREE.Material): void {
  onActorLayer(root, castShadow)
  root.traverse((o) => {
    if (!(o instanceof THREE.SkinnedMesh)) return
    o.boundingSphere = REACHABLE.clone()
    if (material) o.material = material
  })
}

/** A group on a bone, with the figure's own axes while that stands as it was modelled. Call before it moves. */
export function mountOn(bone: THREE.Object3D): THREE.Group {
  const mount = new THREE.Group()
  bone.getWorldQuaternion(mount.quaternion).invert()
  bone.add(mount)
  return mount
}
