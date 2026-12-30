// Old blood on the walls and the floor: one mesh for each region that has any, lit by whatever lights the wall behind it.
import { attribute, float, mix, smoothstep, texture, vec3 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { settings } from '../game/settings'
import type { MallMap } from '../sim/map'
import { FACINGS } from '../sim/openings'
import { disposeTree, keep, nextFrame } from './dispose'
import { rightOf } from './dressingPlan'
import type { Post } from './post'
import { regionOf } from './regions'
import { paintAtlas, TILES } from './stainAtlas'
import { planning, type Stain } from './stainPlan'
import type { TierSettings } from './tiers'

/** Metres that it lies off the wall, clear of the skirting, which stands out by 0.01, and off the floor. */
export const OFF_WALL = 0.014
export const OFF_FLOOR = 0.006
/** Milliseconds of a frame that may go into painting. */
const PAINT_MS = 3

/** Thickness, of 1, from which it shows and from which it covers. */
const EDGE = [0.12, 0.45] as const
/** Dried: brown rather than red, and nearly black where it is thick. Linear. */
const THIN = [0.085, 0.016, 0.011] as const
const THICK = [0.028, 0.006, 0.005] as const
const MATTE = 0.95
/** Where it is thick, right by a lamp. */
const GLOSSY = 0.42

function dried(atlas: THREE.Texture): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, metalness: 0 })
  const stain = attribute('stain', 'vec2')
  const thick = texture(atlas).r.mul(stain.x)
  const body = smoothstep(0.25, 0.85, thick)
  material.colorNode = mix(vec3(...THIN), vec3(...THICK), body)
  material.opacityNode = smoothstep(EDGE[0], EDGE[1], thick).mul(body.mul(0.23).add(0.72))
  material.roughnessNode = mix(float(MATTE), float(GLOSSY), body.mul(stain.y))
  // Far down a corridor a centimetre is less than the depth buffer can tell apart.
  material.polygonOffset = true
  material.polygonOffsetFactor = material.polygonOffsetUnits = -2
  return keep(material)
}

/** By the side of the atlas: painted once, and kept for every maze, as its shader is. */
const looks = new Map<number, Promise<THREE.Material>>()

function look(side: number): Promise<THREE.Material> {
  let made = looks.get(side)
  if (!made) looks.set(side, (made = paint(side)))
  return made
}

async function paint(side: number): Promise<THREE.Material> {
  const painting = paintAtlas(side)
  for (;;) {
    await nextFrame()
    const until = performance.now() + PAINT_MS
    while (performance.now() < until) {
      const { done, value } = painting.next()
      if (!done) continue
      const atlas = new THREE.DataTexture(value, side, side, THREE.RedFormat)
      atlas.minFilter = THREE.LinearMipmapLinearFilter
      atlas.magFilter = THREE.LinearFilter
      atlas.generateMipmaps = true
      atlas.anisotropy = 4
      atlas.needsUpdate = true
      return dried(atlas)
    }
  }
}

/** All of `stains` as one geometry, in the scene's space. */
export function stainGeometry(stains: readonly Stain[]): THREE.BufferGeometry {
  const position = new Float32Array(stains.length * 12)
  const normal = new Float32Array(stains.length * 12)
  const uv = new Float32Array(stains.length * 8)
  const about = new Float32Array(stains.length * 8)
  const index = new Uint16Array(stains.length * 6)
  stains.forEach((s, n) => {
    const [ahead, right] = [FACINGS[s.facing]!, rightOf(s.facing)]
    const { x, y, w, h } = TILES[s.tile]
    // From the top left, against the clock for whoever looks at it.
    ;[[-1, 1], [-1, -1], [1, -1], [1, 1]].forEach(([across, up], i) => {
      const [a, b] = [(across! * s.wide) / 2, (up! * s.tall) / 2]
      // On the floor, up in the picture is toward the wall.
      const out = s.floor ? -b : OFF_WALL
      const at = n * 4 + i
      position[at * 3] = s.x + right[0] * a + ahead[0] * out
      position[at * 3 + 1] = s.floor ? OFF_FLOOR : s.y + b
      position[at * 3 + 2] = -(s.z + right[1] * a + ahead[1] * out)
      if (s.floor) normal[at * 3 + 1] = 1
      else {
        normal[at * 3] = ahead[0]
        normal[at * 3 + 2] = -ahead[1]
      }
      const left = across! < 0 !== s.mirrored
      uv[at * 2] = (x + (left ? 0 : w)) / 8
      uv[at * 2 + 1] = (y + (up! > 0 ? 0 : h)) / 8
      about[at * 2] = s.strength
      about[at * 2 + 1] = s.wet
    })
    index.set([0, 1, 2, 0, 2, 3].map((i) => n * 4 + i), n * 6)
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geometry.setAttribute('stain', new THREE.BufferAttribute(about, 2))
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  geometry.computeBoundingSphere()
  return geometry
}

export interface StainView {
  readonly scene: THREE.Scene
  readonly post: Pick<Post, 'compile'>
  readonly settings: Pick<TierSettings, 'stainEvery' | 'stainAtlas'>
}

/** The blood in the present maze. There is none at all while the player wants less intensity. */
export class Stains {
  private map: MallMap | null = null
  private group: THREE.Group | null = null
  private busy = false
  /** Counts up whenever what is under way has become pointless. */
  private turn = 0
  private readonly forget: () => void

  constructor(private readonly view: StainView) {
    // While there is nothing to see yet, so that it holds up no maze.
    if (!settings.reduceIntensity) void look(view.settings.stainAtlas)
    this.forget = settings.onChange(() => {
      if (settings.reduceIntensity) {
        const old = this.takeDown()
        if (old) disposeTree(old)
      } else if (this.map && !this.busy && !this.group) void this.build(this.map)
    })
  }

  /** Puts them on the walls of `map`, a little in each frame. Never rejects. */
  async show(map: MallMap): Promise<void> {
    if (this.map === map && (this.busy || this.group)) return
    this.map = map
    await this.build(map)
  }

  /** Takes them out of the scene, for the caller to free. */
  remove(): THREE.Group | null {
    this.map = null
    return this.takeDown()
  }

  dispose(): void {
    this.forget()
    const old = this.remove()
    if (old) disposeTree(old)
  }

  private takeDown(): THREE.Group | null {
    this.turn++
    this.busy = false
    const old = this.group
    old?.removeFromParent()
    this.group = null
    return old
  }

  private async build(map: MallMap): Promise<void> {
    if (settings.reduceIntensity) return
    const turn = ++this.turn
    const stale = () => turn !== this.turn
    const { scene, post, settings: { stainEvery, stainAtlas } } = this.view
    this.busy = true
    const material = await look(stainAtlas)
    const plan = planning(map, stainEvery)
    let step = plan.next()
    while (!step.done) {
      await nextFrame()
      if (stale()) return
      step = plan.next()
    }
    const byRegion = new Map<number, Stain[]>()
    for (const stain of step.value.flat()) {
      const { c, r } = map.cellOf(stain)
      const id = regionOf(map, c, r)
      byRegion.set(id, [...(byRegion.get(id) ?? []), stain])
    }
    const group = new THREE.Group()
    group.name = 'stains'
    for (const [id, stains] of byRegion) {
      const mesh = new THREE.Mesh(stainGeometry(stains), material)
      mesh.name = `stains ${id}`
      mesh.receiveShadow = true
      // Before what hangs in front of walls, which hides what is behind it from then on.
      mesh.renderOrder = -1
      group.add(mesh)
    }
    try {
      await post.compile(group)
    } catch (e) {
      console.warn('stains: they could not be prepared, so they may hold up a frame', e)
    }
    await nextFrame()
    if (stale()) return disposeTree(group)
    this.busy = false
    this.group = group
    scene.add(group)
  }
}
