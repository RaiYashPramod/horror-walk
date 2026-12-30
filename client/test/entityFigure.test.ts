import { statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { type Mesh, type MeshBasicNodeMaterial, type Object3D, Quaternion, Vector3 } from 'three/webgpu'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { EntitySnap } from '../src/net/codec'
import { AssetLibrary } from '../src/render/assets'
import { EntityFigure, type EntityShot } from '../src/render/entityFigure'
import { boneOf, modelOf } from '../src/render/rig'
import { TIERS } from '../src/render/tiers'
import { loadCommittedPack } from './glb'

const PACK = fileURLToPath(new URL('../public/assets/characters.glb', import.meta.url))
const FRAME = 1 / 30
const HERE: EntitySnap = { state: 0, floor: 0, x: 0, z: 0, yaw: 0, feeding: false }

let lib: AssetLibrary
let figure: EntityFigure
beforeAll(async () => {
  lib = await AssetLibrary.load('/assets/', ['characters'], { createLoader: async () => ({ loadAsync: loadCommittedPack }) })
})
beforeEach(() => {
  figure = new EntityFigure(TIERS.low)
  figure.wear(modelOf(lib, 'entity')!)
})

const bone = (name: string): Object3D => boneOf(figure.group, name)!
const at = (name: string) => bone(name).getWorldPosition(new Vector3())
const update = (ms: number, snap: EntitySnap | null = HERE) => figure.update(snap, null, 0, ms)
/** Stands idle, fully faded in. */
const idle = () => update(300)
/** The very frame in which a scene starts a clip. */
const shoot = (clip: EntityShot, seconds: number) => {
  figure.play(clip, { at: seconds })
  update(0)
}
const degrees = (a: Quaternion, b: Quaternion) => (a.angleTo(b) * 180) / Math.PI

describe('the face', () => {
  it('is where a scene can look for it, and the mouth is below it', () => {
    idle()
    const face = figure.facePoint(new Vector3())
    expect(face.y).toBeGreaterThan(2.2)
    expect(face.y).toBeLessThan(2.5)
    expect(face.distanceTo(at('eyes'))).toBeLessThan(1e-6)
    const mouth = figure.mouthPoint(new Vector3())
    expect(face.y - mouth.y).toBeGreaterThan(0.08)
    expect(face.distanceTo(mouth)).toBeLessThan(0.2)
  })

  it('moves and turns with the figure', () => {
    idle()
    const before = figure.facePoint(new Vector3())
    // A quarter turn, to face along +x of the map.
    figure.update({ ...HERE, x: 1, z: 1, yaw: 16384 }, null, 0, 0)
    const after = figure.facePoint(new Vector3())
    expect(after.x).toBeCloseTo(1 - before.z, 2)
    expect(after.z).toBeCloseTo(-1 + before.x, 2)
  })

  it('has points on the plain figure too', () => {
    const plain = new EntityFigure(TIERS.low)
    plain.update(HERE, null, 0, 300)
    const face = plain.facePoint(new Vector3())
    expect(face.y).toBeGreaterThan(2.2)
    expect(plain.mouthPoint(new Vector3()).y).toBeLessThan(face.y)
    expect(() => plain.play('scream', { at: 0.1 })).not.toThrow()
  })
})

describe('scream', () => {
  it('has the mouth wide open and the head thrust out by the second frame', () => {
    idle()
    const jaw = bone('jaw').quaternion.clone()
    const face = figure.facePoint(new Vector3())
    shoot('scream', 2 * FRAME)
    expect(degrees(jaw, bone('jaw').quaternion)).toBeGreaterThanOrEqual(55)
    const now = figure.facePoint(new Vector3())
    expect(face.z - now.z).toBeGreaterThan(0.3)
    // Out of its neck as well, not only by leaning.
    expect(at('neck').z - now.z).toBeGreaterThan(0.25)
    expect(figure.mouthPoint(new Vector3()).y).toBeLessThan(now.y - 0.08)
  })

  it('keeps it open to the end, shaking', () => {
    idle()
    const shut = bone('jaw').quaternion.clone()
    const seen = []
    for (let frame = 2; frame < 24; frame++) {
      shoot('scream', frame * FRAME)
      seen.push(degrees(shut, bone('jaw').quaternion))
    }
    expect(Math.min(...seen)).toBeGreaterThan(50)
    expect(Math.max(...seen) - Math.min(...seen)).toBeGreaterThan(2)
  })
})

describe('kill', () => {
  const hands = (seconds: number) => {
    shoot('kill', seconds)
    return [at('hand_l'), at('hand_r')] as const
  }
  const middle = ([l, r]: readonly [Vector3, Vector3]) => l.clone().add(r).multiplyScalar(0.5)

  it('begins where the scream ends, with the face and both hands', () => {
    shoot('scream', 11 * FRAME)
    const [face, ...screaming] = [figure.facePoint(new Vector3()), at('hand_l'), at('hand_r')]
    const reaching = hands(0)
    expect(figure.facePoint(new Vector3()).distanceTo(face!)).toBeLessThan(0.03)
    for (const i of [0, 1] as const) expect(reaching[i].distanceTo(screaming[i]!)).toBeLessThan(0.1)
  })

  it('closes both hands over whoever is before its face, twists and lets go', () => {
    const open = hands(3 * FRAME)
    expect(open[0].distanceTo(open[1])).toBeGreaterThan(0.6)
    const lifted = hands(15 * FRAME)
    expect(lifted[0].distanceTo(lifted[1])).toBeLessThan(0.35)
    const over = middle(lifted)
    // In front of its face, and no higher or lower than that.
    const face = figure.facePoint(new Vector3())
    expect(face.z - over.z).toBeGreaterThan(0.15)
    expect(Math.abs(over.y - face.y)).toBeLessThan(0.3)
    const way = (h: readonly [Vector3, Vector3]) => Math.atan2(h[1].z - h[0].z, h[1].x - h[0].x)
    expect((Math.abs(way(hands(17 * FRAME)) - way(lifted)) * 180) / Math.PI).toBeGreaterThan(45)
    const free = hands(26.9 * FRAME)
    expect(free[0].distanceTo(free[1])).toBeGreaterThan(0.5)
  })
})

describe('play', () => {
  it.each(['scream', 'kill'] as const)('starts %s part-way, at once and fully visible, and then goes back to what its state says', (clip) => {
    shoot(clip, 0.4)
    expect(figure.group.visible).toBe(true)
    expect(figure.skin.opacity).toBe(1)
    const jaw = bone('jaw').quaternion.clone()
    idle()
    shoot(clip, 0.4)
    // No blend from what it did before.
    expect(degrees(jaw, bone('jaw').quaternion)).toBeLessThan(0.01)
    for (let i = 0; i < 40; i++) update(16)
    const after = bone('jaw').quaternion.clone()
    const other = new EntityFigure(TIERS.low)
    other.wear(modelOf(lib, 'entity')!)
    other.update(HERE, null, 0, 300)
    expect(degrees(after, boneOf(other.group, 'jaw')!.quaternion)).toBeLessThan(1)
  })
})

describe('close-up', () => {
  /** What the renderer is given to draw the figure with: every number that can change in its two materials. */
  const drawn = (of: EntityFigure) => {
    const values: unknown[] = []
    const materials = new Set<MeshBasicNodeMaterial>()
    of.group.traverse((o) => (o as Mesh).material && materials.add((o as Mesh).material as MeshBasicNodeMaterial))
    for (const m of materials) {
      values.push(m.opacity, m.transparent, m.color.getHex())
      m.colorNode!.traverse((n) => 'isUniformNode' in n && values.push((n as unknown as { value: unknown }).value))
    }
    return values
  }

  it('reaches both materials, and leaves nothing behind at 0', () => {
    const fresh = new EntityFigure(TIERS.low)
    fresh.wear(modelOf(lib, 'entity')!)
    fresh.update(HERE, null, 0, 300)
    idle()
    const plain = drawn(fresh)
    expect(plain.length).toBeGreaterThan(7)
    expect(drawn(figure)).toEqual(plain)
    figure.closeUp(1)
    const near = drawn(figure)
    expect(near.filter((v, i) => v !== plain[i]).length).toBeGreaterThanOrEqual(2)
    figure.closeUp(7)
    expect(drawn(figure)).toEqual(near)
    figure.closeUp(0)
    expect(drawn(figure)).toEqual(plain)
  })

  it.each(['vanish', 'dispose'] as const)('is over after %s', (end) => {
    idle()
    const plain = drawn(figure)
    figure.closeUp(1)
    const last = drawn(figure)
    expect(last).not.toEqual(plain)
    const group = figure.group.children.slice()
    figure[end]()
    figure.group.add(...group)
    expect(drawn(figure)).toEqual(plain)
  })
})

describe('someone else near by', () => {
  // Well to its side, and nearer than whoever it has caught.
  const aside = { x: 0.8, z: -0.1 }
  const faced = () => {
    const way = new Vector3(0, 0, -1).applyQuaternion(bone('look').getWorldQuaternion(new Quaternion()).multiply(rest.clone().invert()))
    return (Math.atan2(way.x, -way.z) * 180) / Math.PI
  }
  let rest: Quaternion
  beforeEach(() => {
    figure.play('scream')
    update(0)
    rest = bone('look').getWorldQuaternion(new Quaternion())
  })

  it.each(['scream', 'kill'] as const)('does not turn its head during %s', (clip) => {
    figure.play(clip, { at: 0.2 })
    update(0)
    rest = bone('look').getWorldQuaternion(new Quaternion())
    const face = figure.facePoint(new Vector3())
    for (let i = 0; i < 5; i++) {
      figure.play(clip, { at: 0.2 })
      figure.update(HERE, aside, 0, 0)
    }
    expect(Math.abs(faced())).toBeLessThan(1)
    expect(figure.facePoint(new Vector3()).distanceTo(face)).toBeLessThan(0.001)
  })

  it('still turns it when it only stands there', () => {
    figure.vanish()
    figure.update(HERE, null, 0, 300)
    rest = bone('look').getWorldQuaternion(new Quaternion())
    figure.vanish()
    figure.update(HERE, aside, 0, 300)
    expect(Math.abs(faced())).toBeGreaterThan(40)
  })
})

describe('a scene that has the figure', () => {
  const jaw = () => bone('jaw').quaternion.clone()

  it('gets the last pose for a time past the end, and the first for one before the start', () => {
    shoot('kill', 0.8999)
    const [end, mouth] = [at('hand_r'), jaw()]
    shoot('kill', 5)
    expect(at('hand_r').distanceTo(end)).toBeLessThan(0.01)
    expect(degrees(jaw(), mouth)).toBeLessThan(1)
    shoot('kill', 0)
    const start = at('hand_r')
    shoot('kill', -3)
    expect(at('hand_r').distanceTo(start)).toBeLessThan(1e-6)
  })

  it('turns to whom it is told to for one frame, whatever its snapshot says', () => {
    idle()
    const way = () => new Vector3(0, 0, -1).applyQuaternion(figure.group.quaternion)
    // Its snapshot faces along +z of the map; the one it took stands along +x.
    figure.face({ x: 2, z: 0 })
    update(16)
    expect(way().x).toBeCloseTo(1, 5)
    update(16)
    expect(way().z).toBeCloseTo(-1, 5)
  })
})

describe('the committed entity', () => {
  it('keeps to its budget and says of its skin what is hollow and what is a tooth', () => {
    expect(statSync(PACK).size).toBeLessThan(2_000_000)
    const { geometry } = boneOf(figure.group, 'entity_body') as Mesh
    expect(geometry.index!.count / 3).toBeLessThanOrEqual(6000)
    const tone = geometry.attributes.color!
    const seen = { hollow: 0, tooth: 0 }
    for (let i = 0; i < tone.count; i++) {
      if (tone.getX(i) < 0.05) seen.hollow++
      if (tone.getY(i) < 0.4) seen.tooth++
    }
    expect(seen.hollow).toBeGreaterThan(50)
    expect(seen.tooth).toBeGreaterThan(14)
    for (const other of ['player', 'hands']) {
      lib.scene(other)!.traverse((o) => expect((o as Mesh).geometry?.attributes.color).toBeUndefined())
    }
  })

  it('has clips of the agreed length that move its own bones only', () => {
    const own = new Set<string>()
    lib.scene('entity')!.traverse((o) => own.add(o.name))
    const lengths = Object.fromEntries(lib.clips('entity').map((c) => [c.name, Math.round(c.duration * 1000)]))
    expect(lengths).toEqual({ idle: 7000, glide: 3000, stalk: 1800, reach: 800, feed: 4000, scream: 800, kill: 900 })
    for (const clip of lib.clips('entity')) {
      for (const track of clip.tracks) expect(own.has(track.name.split('.')[0]!), `${clip.name}: ${track.name}`).toBe(true)
    }
  })
})
