// Turns the map into a place: grey boxes at first, and then, a region at a time, the modelled pieces that
// `dressingPlan.ts` lays out.
import * as THREE from 'three/webgpu'
import type { MallMap } from '../sim/map'
import { type AssetLibrary, instancePiece } from './assets'
import { BreakerBoxes } from './breakerBoxes'
import { disposeTree, nextFrame } from './dispose'
import { buildCover } from './cover'
import { BREAKERS, COVERS, hasAll, type Pieces, type Placement, planDoors, planExit, planFixtures, planShell, REPLACES, SIGNS } from './dressingPlan'
import type { MallLights } from './lights'
import { batches, mergeBatch } from './merge'
import { buildFittings, buildRegion } from './mallMesh'
import type { Post } from './post'
import { type Region, regionOf, regionsOf } from './regions'

/** The rest is too flat, or too close to a wall, for its shadow to be missed. */
const CASTS_SHADOW = /^(wall_panel|wall_outer|pillar|gate_shutter|shopfront_frame)/
const castsShadow = (piece: string) => CASTS_SHADOW.test(piece)
/** Placements that are merged at a go. More would be felt on a phone; the rest waits for the next frame. */
const MERGE_AT_ONCE = 220

/** One instanced mesh for every piece that is used. */
function instances(lib: AssetLibrary, plan: readonly Placement[]): THREE.InstancedMesh[] {
  const byPiece = new Map<string, Placement[]>()
  for (const p of plan) {
    const poses = byPiece.get(p.piece)
    if (poses) poses.push(p)
    else byPiece.set(p.piece, [p])
  }
  return Array.from(byPiece, ([name, poses]) => {
    const mesh = instancePiece(lib.piece(name)!, poses)
    mesh.castShadow = castsShadow(name)
    mesh.computeBoundingSphere()
    return mesh
  })
}

/** What can really be drawn: `has` alone is also true for rigs, and for a piece that came out as several meshes. */
const drawable = (lib: AssetLibrary): Pieces => ({ has: (name) => lib.piece(name) !== null })

/** The plan by region. */
function byRegion(map: MallMap, plan: readonly Placement[]): Map<number, Placement[]> {
  const out = new Map<number, Placement[]>()
  for (const p of plan) {
    const at = map.cellOf(p)
    const id = regionOf(map, at.c, at.r)
    const list = out.get(id)
    if (list) list.push(p)
    else out.set(id, [p])
  }
  return out
}

export interface ShellView {
  /** Whether anything in this picture casts shadows. */
  readonly shadows: boolean
  readonly lights: Pick<MallLights, 'rebakeStatic'>
  readonly post: Pick<Post, 'compile'>
}

interface Furniture {
  lib: AssetLibrary
  lightSeed: number
  group: THREE.Group
  boxes: ReturnType<BreakerBoxes['fromKit']>
  hasCover: boolean
  hasFixtures: boolean
  hasSign: boolean
}

/** The maze in the scene, all but its lights. */
export class MallShell {
  /** The shutters. They are the same objects before and after the swap, so whoever hides or raises them can hold on. */
  readonly gate = new THREE.Group()
  readonly exitDoor = new THREE.Group()
  /** One group for every region: `walls`, `floor` and `ceiling`, or what has come in their place. */
  private readonly regions: { region: Region; group: THREE.Group }[]
  /** What is not merged, since it changes, moves or is made of something else: cover, breakers, light fixtures, the exit. */
  private readonly rest = new THREE.Group()
  private readonly breakers: BreakerBoxes
  /** Grey boxes that have been replaced. Out of the scene, they still keep their shader for those of the next maze. */
  private readonly spent = new THREE.Group()
  private lib: AssetLibrary | null = null
  private exitOpen = false
  private coverShown = true
  private removed = false

  /**
   * `seed` lays out the wear. `lightSeed` has to be that of `MallLights`. Give the `lib` that `dress` will get if it is
   * there already: cover and breakers are then left out until `dress` brings them, a few frames later, rather than have
   * shaders built for grey ones that nobody will see.
   */
  constructor(
    private readonly scene: THREE.Scene,
    private readonly map: MallMap,
    private readonly seed: number,
    private lightSeed = seed,
    lib: AssetLibrary | null = null,
  ) {
    const fittings = buildFittings(map)
    this.gate.name = 'gate'
    this.exitDoor.name = 'exit door'
    this.gate.add(fittings.getObjectByName('gate')!)
    this.exitDoor.add(fittings.getObjectByName('exit door')!)
    this.breakers = new BreakerBoxes(map)
    this.rest.name = 'rest'
    const models = lib && drawable(lib)
    this.breakers.group.visible = !(models && hasAll(models, BREAKERS))
    this.rest.add(...fittings.children, this.breakers.group)
    if (!(models && hasAll(models, COVERS))) this.rest.add(...buildCover(map, seed, null))
    this.regions = regionsOf(map, map.spawns[0]).map((region) => ({ region, group: named(region, buildRegion(map, region)) }))
    scene.add(...this.regions.map(({ group }) => group), this.rest, this.gate, this.exitDoor)
    this.setExitOpen(false)
  }

  /**
   * Puts whatever models there are in the grey boxes' place: first the breakers and all else that is not merged, then one
   * region after the other, those nearest to the start first. Each is made ready behind the scenes, and frames are let
   * through all the while.
   */
  async dress(lib: AssetLibrary, view: ShellView): Promise<void> {
    const { map, scene } = this
    const models = drawable(lib)
    const replaced = Object.keys(REPLACES).filter((part) => hasAll(models, REPLACES[part]!))
    await nextFrame()
    if (this.removed) return
    const things = this.furniture(lib)
    if (!(await this.prepare(things.group, view))) return
    this.furnish(things)
    // Drawing the new things for the first time and planning the shell each take a good part of a frame.
    await nextFrame()
    if (this.removed) return
    const plan = byRegion(map, planShell(map, models, this.seed))
    await nextFrame()
    if (this.removed) return

    for (const slot of this.regions) {
      const placements = plan.get(slot.region.id)
      if (!placements) continue
      const group = named(slot.region, new THREE.Group())
      let merged = 0
      for (const batch of batches(lib, placements, view.shadows ? castsShadow : null)) {
        if (merged && merged + batch.placements.length > MERGE_AT_ONCE) {
          await nextFrame()
          if (this.removed) return disposeTree(group)
          merged = 0
        }
        group.add(mergeBatch(lib, batch))
        merged += batch.placements.length
      }
      if (!(await this.prepare(group, view))) return
      const grey = slot.group
      for (const part of [...grey.children]) if (!replaced.includes(part.name)) group.add(part)
      scene.remove(grey)
      scene.add(group)
      this.spent.add(grey)
      slot.group = group
    }

    view.lights.rebakeStatic()
  }

  /** The kit's version of `rest`, in one group. */
  private furniture(lib: AssetLibrary): Furniture {
    const { map, lightSeed } = this
    const models = drawable(lib)
    const fixtures = new THREE.Group().add(...instances(lib, planFixtures(map, models, lightSeed)))
    fixtures.name = 'fixtures'
    const cover = hasAll(models, COVERS) ? buildCover(map, this.seed, lib) : []
    const exit = planExit(map, models)
    const dead = exit.filter((p) => p.piece === SIGNS[0]).map((p) => ({ ...p, piece: SIGNS[1] }))
    const boxes = this.breakers.fromKit(lib)
    const group = new THREE.Group().add(...cover, ...instances(lib, [...exit, ...dead]), fixtures, ...Object.values(boxes ?? {}))
    return { lib, lightSeed, group, boxes, hasCover: cover.length > 0, hasFixtures: fixtures.children.length > 0, hasSign: dead.length > 0 }
  }

  /** Whether what hangs in the hiding places is to be seen. */
  showCover(shown: boolean): void {
    this.coverShown = shown
    for (const o of this.rest.children) if (o.userData.passable) o.visible = shown
  }

  private furnish({ lib, lightSeed, group, boxes, hasCover, hasFixtures, hasSign }: Furniture): void {
    this.lib = lib
    const slats = hasCover && this.rest.getObjectByName('cover')
    if (slats) {
      this.rest.remove(slats)
      disposeTree(slats)
    }
    if (boxes) this.breakers.adopt(boxes)
    this.breakers.group.visible = true
    this.rest.add(...group.children)
    this.showCover(this.coverShown)
    this.hangDoors(this.gate, 'G')
    this.hangDoors(this.exitDoor, 'E')
    // The glowing tubes themselves stay: `lights.ts` animates them, and the modelled housings have a slot for them.
    if (hasFixtures) hide(this.scene, 'light housings')
    if (hasSign) hide(this.scene, 'exit sign')
    this.setExitOpen(this.exitOpen)
    if (lightSeed !== this.lightSeed) this.refit()
  }

  /** Call along with `MallLights.setSeed`. */
  setLightSeed(seed: number): void {
    if (seed === this.lightSeed) return
    this.lightSeed = seed
    this.refit()
  }

  /** Call along with `MallLights.setPowered`. */
  setBreakers(thrown: number): void {
    this.breakers.show(thrown)
  }

  /** Whether the exit has power: its sign is lit, and so is the strip on the ground. */
  setExitOpen(open: boolean): void {
    this.exitOpen = open
    for (const [name, visible] of [['exit', open], [SIGNS[0], open], [SIGNS[1], !open]] as const) {
      const thing = this.rest.getObjectByName(name)
      if (thing) thing.visible = visible
    }
  }

  /** Takes it out of the scene, for the caller to free. Models that are still being made ready are not added any more. */
  remove(): THREE.Group {
    this.removed = true
    return new THREE.Group().add(...this.regions.map(({ group }) => group), this.rest, this.gate, this.exitDoor, this.spent)
  }

  /** Waits until `things` can be shown without holding up a frame. False if there is nowhere to show them any more. */
  private async prepare(things: THREE.Group, view: ShellView): Promise<boolean> {
    try {
      await view.post.compile(things)
    } catch (e) {
      console.warn('assets: some models could not be prepared, so they may hold up a frame', e)
    }
    await nextFrame()
    if (this.removed) disposeTree(things)
    return !this.removed
  }

  private hangDoors(door: THREE.Group, kind: 'G' | 'E'): void {
    const plan = planDoors(this.map, drawable(this.lib!), kind)
    if (!plan.length) return
    disposeTree(door)
    door.clear().add(...instances(this.lib!, plan))
  }

  private refit(): void {
    const old = this.rest.getObjectByName('fixtures')
    if (!old || !this.lib) return
    disposeTree(old)
    old.clear().add(...instances(this.lib, planFixtures(this.map, drawable(this.lib), this.lightSeed)))
  }
}

function named(region: Region, group: THREE.Group): THREE.Group {
  group.name = `region ${region.id}`
  return group
}

function hide(scene: THREE.Scene, name: string): void {
  const thing = scene.getObjectByName(name)
  if (thing) thing.visible = false
}
