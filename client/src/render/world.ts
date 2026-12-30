// Everything in the scene that follows from the map: the maze itself, its doors, and which fixtures the lights hang
// from. A new map replaces all of it; players, the entity, sound and controls live on.
import type * as THREE from 'three/webgpu'
import type { MallMap } from '../sim/map'
import { KIT, type AssetLibrary } from './assets'
import { disposeTree, nextFrame } from './dispose'
import { MallShell } from './dressing'
import type { MallLights } from './lights'
import { WALL_HEIGHT } from './mallMesh'
import type { Post } from './post'
import { Stains } from './stains'
import { TIERS, type Tier } from './tiers'

/** The part of `MallRenderer` used here. */
export interface WorldView {
  readonly scene: THREE.Scene
  readonly lights: MallLights
  readonly post: Pick<Post, 'compile'>
  readonly tier: Tier
}

export class World {
  private shell: MallShell | null = null
  private map: MallMap | null = null
  private lib: AssetLibrary | null = null
  private dressing = false
  /** Whether there has been a frame with this maze in it. */
  private drawn = false
  private disposed = false
  /** Whether each door is in the way, for light too. */
  private gateShut = true
  private exitShut = true
  private exitPowered = false
  private readonly stains: Stains
  private thrown = 0
  /** What is left of the maze before, until the new one has all that it will have. */
  private leaving: (THREE.Object3D | null | undefined)[] = []

  /** `lib` is not waited for: until it comes, and if it never does, the maze is made of grey boxes. */
  constructor(private readonly view: WorldView, lib: Promise<AssetLibrary> | null = null) {
    this.stains = new Stains({ scene: view.scene, post: view.post, settings: TIERS[view.tier] })
    void lib?.then((loaded) => this.adopt(loaded))
  }

  /** Takes the art in use, now or as soon as the grey maze has been drawn. Without the kit there is none for a maze. */
  adopt(lib: AssetLibrary): void {
    if (this.disposed || lib.failed.includes(KIT)) return
    this.lib = lib
    if (this.drawn) this.dress()
  }

  /** The lights themselves outlast every map: new ones would have every shader compiled anew. */
  get lights(): MallLights {
    return this.view.lights
  }

  /** All shutters of the lobby together. Null before the first map. */
  get gate(): THREE.Object3D | null {
    return this.shell?.gate ?? null
  }

  get exitDoor(): THREE.Object3D | null {
    return this.shell?.exitDoor ?? null
  }

  /** Whether what is in the scene is all that there is to come for this map. */
  get ready(): boolean {
    return this.shell !== null && !this.dressing
  }

  /** Puts `map` in the place of whatever was there, its doors shut. `seed` decides which tubes work. */
  install(map: MallMap, seed: number): void {
    if (this.disposed) return
    this.sweep()
    // Freed only once the new maze is complete: three.js drops a shader with the last thing that uses it, and would have
    // to build the very same ones again.
    this.leaving = [this.shell?.remove(), this.stains.remove(), this.view.lights.setMap(map, seed, true)]
    this.map = map
    const shell = (this.shell = new MallShell(this.view.scene, map, map.seed, seed, this.lib))
    this.gateShut = this.exitShut = true
    this.exitPowered = false
    this.thrown = 0
    this.view.lights.rebakeStatic()
    this.dressing = this.lib !== null
    this.drawn = false
    // The next frame has a whole maze to draw for the first time, so planning waits for the one after it.
    void nextFrame().then(nextFrame).then(() => {
      if (shell !== this.shell) return
      this.drawn = true
      this.view.lights.plan()
      if (this.lib) this.dress()
      else {
        this.sweep()
        void this.stains.show(map)
      }
    })
  }

  /** Whether what hangs in the hiding places of this maze is to be seen. */
  showCover(shown: boolean): void {
    this.shell?.showCover(shown)
  }

  setLightSeed(seed: number): void {
    this.view.lights.setSeed(seed)
    this.shell?.setLightSeed(seed)
  }

  /** Shows which breakers have been thrown, a bit for each, and lights their rooms. */
  setBreakers(thrown: number): void {
    if (!this.shell || thrown === this.thrown) return
    this.thrown = thrown
    this.shell.setBreakers(thrown)
    this.view.lights.setPowered(thrown)
    this.view.lights.rebakeStatic()
  }

  /** How far each door is up: 0 shut .. 1 open. The exit's sign is lit from the moment that its door moves. */
  setDoors(gate: number, exit: number): void {
    if (!this.shell) return
    raise(this.shell.gate, gate)
    raise(this.shell.exitDoor, exit)
    if (this.exitPowered !== exit > 0) {
      this.exitPowered = exit > 0
      this.shell.setExitOpen(this.exitPowered)
      this.view.lights.setExitLit(this.exitPowered)
    }
    if (this.gateShut === gate < 1 && this.exitShut === exit < 1) return
    this.gateShut = gate < 1
    this.exitShut = exit < 1
    // Shadows baked while it was there, or not, are wrong now.
    this.view.lights.rebakeStatic()
  }

  dispose(): void {
    this.disposed = true
    this.sweep()
    this.stains.dispose()
    this.leaving = [this.shell?.remove(), this.view.lights.setMap(null, 0)]
    this.sweep()
    this.shell = this.map = null
  }

  private sweep(): void {
    for (const old of this.leaving) if (old) disposeTree(old)
    this.leaving = []
  }

  private dress(): void {
    const { shell, lib, map } = this
    if (!shell || !lib || !map) return
    this.dressing = true
    const { lights, post } = this.view
    const dressed = shell.dress(lib, { lights, post, shadows: lights.flashlight.castShadow })
    void dressed.then(() => (shell === this.shell ? this.stains.show(map) : undefined)).finally(() => {
      if (shell !== this.shell) return
      this.dressing = false
      this.sweep()
    })
  }
}

function raise(door: THREE.Object3D, by: number): void {
  door.visible = by < 1
  // It shrinks up into its housing; sliding, it would stick out over the ceiling.
  door.scale.y = Math.max(1 - by, 0.001)
  door.position.y = by * WALL_HEIGHT
}
