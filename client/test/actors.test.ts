import maze from '@shared/map/maze-9.json'
import {
  AnimationClip, Bone, Box3, BoxGeometry, Float32BufferAttribute, Group, type Material, MeshStandardMaterial, type Mesh, type Object3D,
  PerspectiveCamera, Quaternion, QuaternionKeyframeTrack, Scene, Skeleton, SkinnedMesh, SpotLight, Uint16BufferAttribute, Vector3,
} from 'three/webgpu'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PF_ALIVE, PF_CROUCHED, PF_FLASHLIGHT, yawToRad, type EntitySnap } from '../src/net/codec'
import { entityPace, entityStoop } from '../src/render/entityFigure'
import { Actors, entityClip, eyeScale, fadeStep, playerClip, Rig } from '../src/render/actors'
import { AssetLibrary } from '../src/render/assets'
import { EYE_STAND, toScene } from '../src/render/coords'
import { ACTOR_LAYER, MallLights } from '../src/render/lights'
import { TIERS } from '../src/render/tiers'
import { MallMap } from '../src/sim/map'
import { playerSnap } from './fakeNet'
import { loadCommittedPack } from './glb'

const map = MallMap.parse(maze)
const entityAt = (x: number, z: number, yaw = 0): EntitySnap => ({ state: 1, floor: 0, x, z, yaw, feeding: false })

let scene: Scene
let actors: Actors
beforeEach(() => {
  scene = new Scene()
  actors = new Actors(scene, TIERS.low)
})

describe('entity', () => {
  const group = () => scene.getObjectByName('entity')!

  it('fades over 300 ms and stays where it was seen while it goes', () => {
    actors.setEntity(null, [], null, 0, 16)
    expect(group().visible).toBe(false)
    actors.setEntity(entityAt(20, 30), [], null, 0, 100)
    expect(group().visible).toBe(true)
    expect(group().position.toArray()).toEqual([20, 0, -30])
    for (let i = 0; i < 3; i++) actors.setEntity(entityAt(20, 30), [], null, 0, 100)
    actors.setEntity(null, [], null, 0, 200)
    expect(group().visible).toBe(true)
    expect(group().position.x).toBe(20)
    actors.setEntity(null, [], null, 0, 110)
    expect(group().visible).toBe(false)
    expect(fadeStep(0, 1, 150)).toBeCloseTo(0.5, 9)
  })

  it('is about 2.6 m tall and very thin', () => {
    actors.setEntity(entityAt(0, 0), [], null, 0, 300)
    const size = new Box3().setFromObject(group()).getSize(new Vector3())
    expect(size.y).toBeGreaterThan(2.4)
    expect(size.y).toBeLessThan(2.75)
    expect(size.x).toBeLessThan(0.65)
  })

  it('turns its head to the nearest player still in the mall', () => {
    const face = (yaw: number, players: Parameters<Actors['setEntity']>[1], me: { x: number; z: number } | null) => {
      for (let i = 0; i < 200; i++) actors.setEntity(entityAt(0, 0, yaw), players, me, 0, 50)
      scene.updateMatrixWorld(true)
      const head = group().children.at(-1)!.children.at(-1)!
      return new Vector3(0, 0, -1).transformDirection(head.matrixWorld)
    }
    // Body facing +z. A player to its +x, and a dead one closer on the other side.
    const alive = playerSnap(0, 5, 5)
    const dead = playerSnap(1, -1, 1, { flags: 0 })
    let dir = face(0, [alive, dead], null)
    expect(dir.x).toBeGreaterThan(0.5)
    expect(-dir.z).toBeGreaterThan(0.5)
    dir = face(0, [alive], { x: -2, z: 2 })
    expect(dir.x).toBeLessThan(-0.5)
    // Looks down at people, who are shorter.
    expect(dir.y).toBeLessThan(-0.05)
  })
})

describe('entity eyes', () => {
  // A phone: 360 lines, 75° from top to bottom.
  const FOCAL = 360 / (2 * Math.tan((75 / 2) * (Math.PI / 180)))
  const pixels = (d: number) => (eyeScale(d, FOCAL, 2.5) * 0.022 * FOCAL) / d

  it('are life-size up close, and then never below the least size until the limit', () => {
    expect(eyeScale(0, FOCAL, 2.5)).toBe(1)
    expect(eyeScale(1.5, FOCAL, 2.5)).toBe(1)
    for (const d of [3, 5, 10, 14]) expect(pixels(d)).toBeCloseTo(2.5, 6)
    expect(eyeScale(40, FOCAL, 2.5)).toBe(7)
    // More lines need less help.
    expect(eyeScale(10, 5 * FOCAL, 2.5)).toBe(1)
  })

  it('grow and part only for someone it faces', () => {
    const eyes = () => scene.getObjectByName('eyes')!.children
    // Yaw 0 faces sim +z, which is scene −z.
    actors.setEntity(entityAt(0, 0), [], null, 0, 300)
    actors.entity.sizeEyes(new Vector3(0, 1.65, -10), FOCAL)
    expect(eyes()[0]!.scale.x).toBeCloseTo(eyeScale(10, FOCAL, 2.5), 6)
    expect(eyes().map((e) => e.position.x)).toEqual([-0.07, 0.07])
    actors.entity.sizeEyes(new Vector3(0, 1.65, 10), FOCAL)
    expect(eyes().map((e) => e.scale.x)).toEqual([1, 1])
    expect(eyes().map((e) => e.position.x)).toEqual([-0.034, 0.034])
  })
})

describe('players', () => {
  const figures = () => scene.children.filter((o) => o.type === 'Group' && o.name !== 'entity')

  it('shows those present, except the one the camera is in', () => {
    actors.setPlayers([playerSnap(0, 1, 2), playerSnap(1, 3, 4), playerSnap(2, 5, 6, { flags: 0 })], 2, 0, 16)
    expect(figures().filter((f) => f.visible).map((f) => f.position.toArray())).toEqual([[3, 0, -4]])
    actors.setPlayers([], 2, null, 16)
    expect(figures().some((f) => f.visible)).toBe(false)
  })

  it('lowers the crouched and points the beam where they look', () => {
    const height = (flags: number) => {
      for (let i = 0; i < 50; i++) actors.setPlayers([playerSnap(1, 0, 0, { flags, yaw: 16384 })], 2, null, 50)
      scene.updateMatrixWorld(true)
      return new Box3().setFromObject(figures()[1]!.children[0]!).max.y
    }
    const standing = height(PF_ALIVE | PF_FLASHLIGHT)
    const torch = figures()[1]!.children[1]!
    expect(torch.visible).toBe(true)
    // Yaw 16384 looks along +x.
    expect(new Box3().setFromObject(torch).max.x).toBeGreaterThan(6)
    expect(height(PF_ALIVE | PF_CROUCHED)).toBeLessThan(0.7 * standing)
    expect(torch.visible).toBe(false)
  })
})

describe('shadows', () => {
  it('of actors are cast by the torch but never baked into the fixed lights', () => {
    new MallLights(scene, TIERS.high).setMap(map, 1)
    const lights = scene.children.filter((o): o is SpotLight => o instanceof SpotLight && o.castShadow)
    const casters: Object3D[] = []
    scene.getObjectByName('entity')!.traverse((o) => (o as Mesh).isMesh && casters.push(o))
    expect(casters.length).toBeGreaterThan(5)
    for (const light of lights) {
      const sees = casters.some((o) => o.layers.test(light.shadow.camera.layers))
      expect(sees, light.name).toBe(light.name === 'flashlight')
    }
    expect(casters[0]!.layers.isEnabled(ACTOR_LAYER)).toBe(true)
  })
})

/** A rig of one box on a chain of bones, whose every clip turns `spine` to an angle of its own. */
function fakeModel(name: string, bones: string[], angles: Record<string, number>): Group {
  const root = new Group()
  root.name = name
  root.userData = { name, footprint: [1, 1], height: 2 }
  const chain = bones.map((bone) => Object.assign(new Bone(), { name: `${name}_${bone}`, userData: { name: bone } }))
  chain.forEach((bone, i) => {
    bone.position.y = 0.3
    ;(chain[i - 1] ?? root).add(bone)
  })
  const box = new BoxGeometry(0.3, 1.6, 0.3).translate(0, 0.8, 0)
  const n = box.attributes.position!.count
  box.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(4 * n), 4))
  box.setAttribute('skinWeight', new Float32BufferAttribute(Array.from({ length: 4 * n }, (_, i) => (i % 4 ? 0 : 1)), 4))
  const mesh = new SkinnedMesh(box, new MeshStandardMaterial())
  root.add(mesh)
  root.updateMatrixWorld(true)
  mesh.bind(new Skeleton(chain))
  const turn = (a: number) => new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), a).toArray()
  root.animations = Object.entries(angles).map(([clip, a]) =>
    new AnimationClip(clip, 1, [new QuaternionKeyframeTrack(`${name}_spine.quaternion`, [0, 1], [...turn(a), ...turn(a)])]))
  return root
}

const PLAYER_ANGLES = { idle: 0.1, walk: 0.2, run: 0.3, crouch_idle: 0.4, crouch_walk: 0.5 }
const ENTITY_ANGLES = { idle: 0.1, glide: 0.2, stalk: 0.3, reach: 0.4, feed: 0.5 }
const fakes = () => ({
  player: fakeModel('player', ['spine', 'flashlight'], PLAYER_ANGLES),
  hands: fakeModel('hands', ['spine', 'flashlight'], { idle: 0.1, raise: 0.2, lower: 0.3 }),
  entity: fakeModel('entity', ['spine', 'look', 'head', 'eyes'], ENTITY_ANGLES),
})

const library = (nodes: Group[]) => {
  const animations = nodes.flatMap((node) => node.animations.map((clip) => Object.assign(clip.clone(), { name: `${node.name}:${clip.name}` })))
  const pack = { scene: new Group().add(...nodes), animations }
  return AssetLibrary.load('/', ['characters'], { createLoader: async () => ({ loadAsync: async () => pack }) })
}

const named = (root: Object3D, name: string): Object3D => {
  let found: Object3D | undefined
  root.traverse((o) => (found ??= o.userData.name === name ? o : undefined))
  if (!found) throw new Error(`no ${name}`)
  return found
}
/** The angle of the one bone that the fake clips turn: which clips are at work, and how much. */
const angle = (root: Object3D) => 2 * Math.asin(named(root, 'spine').quaternion.x)

describe('clips', () => {
  it('of players follow speed and crouching', () => {
    expect([0, 0.19, 0.21, 2.2, 2.99, 3.01, 4.5].map((v) => playerClip(v, false))).toEqual(['idle', 'idle', 'walk', 'walk', 'walk', 'run', 'run'])
    expect([0, 0.19, 0.21, 4.5].map((v) => playerClip(v, true))).toEqual(['crouch_idle', 'crouch_idle', 'crouch_walk', 'crouch_walk'])
  })

  it('of the entity follow its state', () => {
    expect([0, 1, 2, 3, 4, 5].map((state) => entityClip(state, false))).toEqual(['idle', 'glide', 'glide', 'stalk', 'glide', 'feed'])
    expect(entityClip(1, true)).toBe('feed')
    // Charging and out of breath it is the same walk, but not the same pace, nor as upright.
    expect([6, 7, 8].map((state) => entityClip(state, false))).toEqual(['stalk', 'kill', 'idle'])
    expect(entityPace(3)).toBeGreaterThan(2 * entityPace(6))
    for (let ms = 0; ms < 3000; ms += 50) expect(Math.min(entityStoop(6, ms), entityStoop(8, ms))).toBeGreaterThan(entityStoop(3, ms) + 0.1)
    expect(entityClip(9, false)).toBe('idle')
  })
})

describe('Rig', () => {
  const rigged = (once: string[] = []) => {
    const model = fakes().player
    return new Rig(model, model.animations, once)
  }

  it('starts in its first clip, not in the pose it was modelled in', () => {
    const rig = rigged()
    rig.play('walk')
    rig.update(0)
    expect(angle(rig.root)).toBeCloseTo(0.2, 5)
  })

  it('blends to another clip within 150 ms, without a jump when that is interrupted', () => {
    const rig = rigged()
    rig.play('idle')
    rig.update(16)
    rig.play('run')
    rig.update(75)
    expect(angle(rig.root)).toBeCloseTo(0.2, 2)
    let before = angle(rig.root)
    for (const clip of ['crouch_walk', 'walk', 'idle']) {
      rig.play(clip)
      rig.update(15)
      expect(Math.abs(angle(rig.root) - before)).toBeLessThan(0.06)
      before = angle(rig.root)
    }
    rig.update(100)
    rig.update(100)
    expect(angle(rig.root)).toBeCloseTo(0.1, 5)
  })

  it('does not start a clip over that is already playing', () => {
    const rig = rigged()
    rig.play('walk')
    rig.update(90)
    rig.play('walk')
    rig.update(90)
    expect(rig.time).toBeCloseTo(0.18, 5)
    rig.play('walk', true)
    rig.update(10)
    expect(rig.time).toBeCloseTo(0.01, 5)
  })

  it('advances by real time, but by 100 ms at most', () => {
    const rig = rigged()
    rig.play('walk')
    rig.update(40)
    expect(rig.time).toBeCloseTo(0.04, 5)
    rig.update(5000)
    expect(rig.time).toBeCloseTo(0.14, 5)
  })

  it('stops at the end of a clip that plays once', () => {
    const rig = rigged(['walk'])
    rig.play('walk')
    for (let i = 0; i < 9; i++) rig.update(100)
    expect(rig.done).toBe(false)
    for (let i = 0; i < 9; i++) rig.update(100)
    expect(rig.done).toBe(true)
    expect(angle(rig.root)).toBeCloseTo(0.2, 5)
  })

  it('ignores a clip it does not have', () => {
    const rig = rigged()
    rig.play('walk')
    rig.play('fly')
    rig.update(200)
    expect(angle(rig.root)).toBeCloseTo(0.2, 5)
  })
})

/** Copies of what is new are drawn below the floor for one frame, and gone by the next. */
function afterTrying(where: Scene, who: Actors): void {
  const count = () => where.children.filter((o) => o.position.y === -20).length
  who.setPlayers([], 2, null, 16)
  expect(count()).toBeGreaterThan(0)
  who.setPlayers([], 2, null, 16)
  expect(count()).toBe(0)
}

describe('rigged players', () => {
  const figure = (id: number) => scene.children.filter((o) => o.type === 'Group' && o.name !== 'entity')[id]!
  const rigOf = (id: number) => figure(id).children[2]
  /** Walks player 1 along +z at `speed` for a second. */
  const go = (speed: number, flags = PF_ALIVE, from = 0) => {
    for (let i = 1; i <= 50; i++) actors.setPlayers([playerSnap(1, 5, from + (speed * i) / 50, { flags })], 2, null, 20)
    return angle(rigOf(1)!)
  }
  beforeEach(async () => {
    const { player, entity } = fakes()
    actors.adopt(await library([player, entity]))
    afterTrying(scene, actors)
  })

  it('get a skeleton when they first appear and lose it when they leave', () => {
    actors.setPlayers([playerSnap(0, 0, 0)], 2, null, 16)
    expect(rigOf(0)).toBeDefined()
    expect(rigOf(1)).toBeUndefined()
    // In their first clip from the first frame.
    expect(angle(rigOf(0)!)).toBeCloseTo(0.1, 5)
    expect(figure(0).children[0]!.visible).toBe(false)
    const freed = vi.spyOn(Skeleton.prototype, 'dispose')
    actors.setPlayers([playerSnap(1, 0, 0)], 2, null, 16)
    expect(rigOf(0)).toBeUndefined()
    expect(rigOf(1)).toBeDefined()
    expect(freed).toHaveBeenCalledTimes(1)
    actors.dispose()
    // The second player's and the entity's.
    expect(freed).toHaveBeenCalledTimes(3)
    freed.mockRestore()
  })

  it('do not share bones', () => {
    actors.setPlayers([playerSnap(0, 0, 0), playerSnap(1, 3, 0, { flags: PF_ALIVE | PF_CROUCHED })], 2, null, 16)
    expect(angle(rigOf(0)!)).toBeCloseTo(0.1, 5)
    expect(angle(rigOf(1)!)).toBeCloseTo(0.4, 5)
  })

  it('stand, walk, run and crouch by how fast they really move', () => {
    expect(go(0)).toBeCloseTo(0.1, 3)
    expect(go(2.2)).toBeCloseTo(0.2, 3)
    expect(go(4.5, PF_ALIVE, 2.2)).toBeCloseTo(0.3, 3)
    expect(go(1.1, PF_ALIVE | PF_CROUCHED, 6.7)).toBeCloseTo(0.5, 3)
    expect(go(0, PF_ALIVE | PF_CROUCHED, 7.8)).toBeCloseTo(0.4, 3)
  })

  it('jump over more than 2 m into the pose for standing still, without a blend', () => {
    go(4.5)
    actors.setPlayers([playerSnap(1, 5, 30)], 2, null, 16)
    expect(figure(1).position.z).toBe(-30)
    expect(angle(rigOf(1)!)).toBeCloseTo(0.1, 5)
  })

  it('carry the torch at the bone made for it, pointing where they look', () => {
    actors.setPlayers([playerSnap(1, 4, 9, { flags: PF_ALIVE | PF_FLASHLIGHT, yaw: 16384 })], 2, null, 16)
    scene.updateMatrixWorld(true)
    const torch = figure(1).children[1]!
    const lens = named(rigOf(1)!, 'flashlight')
    expect(torch.getWorldPosition(new Vector3()).distanceTo(lens.getWorldPosition(new Vector3()))).toBeLessThan(1e-5)
    expect(new Vector3(0, 0, -1).transformDirection(torch.matrixWorld).x).toBeCloseTo(1, 5)
  })

  it('cast no shadows where there are none', async () => {
    const casts = (root: Object3D) => {
      const out: boolean[] = []
      root.traverse((o) => o instanceof SkinnedMesh && out.push(o.castShadow))
      return out
    }
    actors.setPlayers([playerSnap(1, 0, 0)], 2, null, 16)
    expect(casts(scene)).toEqual([false, false])
    const other = new Scene()
    const lit = new Actors(other, TIERS.high)
    lit.adopt(await library(Object.values(fakes()).filter((m) => m.name !== 'hands')))
    afterTrying(other, lit)
    lit.setPlayers([playerSnap(1, 0, 0)], 2, null, 16)
    expect(casts(other)).toEqual([true, true])
  })
})

describe('rigged entity', () => {
  const group = () => scene.getObjectByName('entity')!
  const act = (state: number, frames = 20) => {
    for (let i = 0; i < frames; i++) actors.setEntity({ ...entityAt(0, 0), state }, [], null, 0, 20)
    return angle(group())
  }
  beforeEach(async () => actors.adopt(await library([fakes().entity])))

  it('takes the place of the plain one, eyes and fade included', () => {
    expect(group().children).toHaveLength(1)
    actors.setEntity(entityAt(0, 0), [], null, 0, 150)
    const materials: Material[] = []
    group().traverse((o) => (o as Mesh).isMesh && materials.push((o as Mesh).material as Material))
    expect(materials).toHaveLength(3)
    for (const material of materials) {
      expect(material.transparent).toBe(true)
      expect(material.opacity).toBeCloseTo(0.5, 6)
      // Unlit.
      expect('isMeshBasicNodeMaterial' in material).toBe(true)
    }
    expect(named(group(), 'eyes').getObjectByName('eyes')!.children).toHaveLength(2)
    actors.entity.sizeEyes(new Vector3(0, 1.65, -10), 500)
    expect(scene.getObjectByName('eyes')!.children[0]!.scale.x).toBeCloseTo(eyeScale(10, 500, TIERS.low.entityEyePx), 6)
    actors.entity.sizeEyes(new Vector3(0, 1.65, 10), 500)
    expect(scene.getObjectByName('eyes')!.children[0]!.scale.x).toBe(1)
  })

  it('moves as its state says, from the first frame it is seen', () => {
    expect(act(3, 1)).toBeCloseTo(0.3, 5)
    expect(act(1)).toBeCloseTo(0.2, 5)
    expect(act(5)).toBeCloseTo(0.5, 5)
    expect(act(0)).toBeCloseTo(0.1, 5)
  })

  it('looks at the nearest player, without winding its neck up over time', () => {
    const face = (x: number, frames: number) => {
      for (let i = 0; i < frames; i++) actors.setEntity(entityAt(0, 0), [], { x, z: 3 }, 0, 50)
      scene.updateMatrixWorld(true)
      return new Vector3(0, 0, -1).transformDirection(scene.getObjectByName('eyes')!.matrixWorld)
    }
    const right = face(3, 100)
    expect(right.x).toBeGreaterThan(0.5)
    expect(right.y).toBeLessThan(-0.05)
    expect(face(3, 100).distanceTo(right)).toBeLessThan(1e-4)
    expect(face(-3, 100).x).toBeLessThan(-0.5)
  })
})

describe('own hands', () => {
  const camera = new PerspectiveCamera()
  const hands = () => camera.children[0]
  const hold = (shown: boolean, on: boolean, ms: number) => {
    for (let t = 0; t < ms; t += 20) actors.setHands(camera, shown, on, 20)
  }
  beforeEach(async () => {
    camera.clear()
    actors.adopt(await library([fakes().hands]))
  })

  it('come up with the torch and go down with it', () => {
    hold(true, false, 100)
    expect(hands()?.visible ?? false).toBe(false)
    hold(true, true, 500)
    expect(hands()!.visible).toBe(true)
    expect(angle(hands()!)).toBeCloseTo(0.2, 5)
    hold(true, true, 1000)
    expect(angle(hands()!)).toBeCloseTo(0.1, 5)
    hold(true, false, 500)
    expect(hands()!.visible).toBe(true)
    expect(angle(hands()!)).toBeCloseTo(0.3, 5)
    hold(true, false, 1000)
    expect(hands()!.visible).toBe(false)
  })

  it('are only there for whoever has them', () => {
    hold(true, true, 500)
    hold(false, true, 20)
    expect(hands()!.visible).toBe(false)
  })
})

describe('without the characters', () => {
  it('everybody stays as they were', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const none = await AssetLibrary.load('/', ['characters'], { createLoader: async () => ({ loadAsync: async () => Promise.reject(new Error('404')) }) })
    vi.restoreAllMocks()
    const camera = new PerspectiveCamera()
    actors.adopt(none)
    actors.setPlayers([playerSnap(0, 1, 2)], 2, null, 16)
    actors.setEntity(entityAt(3, 3), [], null, 0, 300)
    actors.setHands(camera, true, true, 16)
    const [body, , rig] = scene.children.find((o) => o.type === 'Group' && o.name !== 'entity')!.children
    expect(body!.visible).toBe(true)
    expect(rig).toBeUndefined()
    expect(scene.getObjectByName('entity')!.children.length).toBeGreaterThan(1)
    expect(camera.children).toHaveLength(0)
  })
})

// The file in the repository, as the game's own loader reads it.
describe('the committed characters', () => {
  let lib: AssetLibrary
  beforeAll(async () => {
    lib = await AssetLibrary.load('/assets/', ['characters'], { createLoader: async () => ({ loadAsync: loadCommittedPack }) })
  })
  const rig = (name: string) => new Rig(lib.scene(name)!, lib.clips(name))
  const at = (r: Rig, bone: string) => named(r.root, bone).getWorldPosition(new Vector3())
  /** The rig `ms` into a clip. */
  const pose = (r: Rig, clip: string, ms: number) => {
    r.play(clip, true)
    r.snap()
    for (let left = ms; left > 0; left -= 100) r.update(Math.min(left, 100))
    if (ms === 0) r.update(0)
    r.root.updateMatrixWorld(true)
    return r
  }

  it('have all their clips, each moving bones of its own figure only', () => {
    const clips = {
      player: ['crouch_idle', 'crouch_walk', 'idle', 'run', 'walk'], hands: ['idle', 'lower', 'raise'],
      entity: ['feed', 'glide', 'idle', 'kill', 'reach', 'scream', 'stalk'],
    }
    for (const [name, expected] of Object.entries(clips)) {
      expect(lib.clips(name).map((c) => c.name).sort()).toEqual(expected)
      const own = new Set<string>()
      lib.scene(name)!.traverse((o) => own.add(o.name))
      for (const clip of lib.clips(name)) {
        expect(clip.tracks.length).toBeGreaterThan(5)
        for (const track of clip.tracks) expect(own.has(track.name.split('.')[0]!), `${clip.name}: ${track.name}`).toBe(true)
      }
    }
    expect(lib.clips('entity').find((c) => c.name === 'reach')!.duration).toBeCloseTo(0.8, 5)
    expect(lib.clips('entity').find((c) => c.name === 'feed')!.duration).toBeCloseTo(4, 5)
  })

  it('face the way they move, with the torch in the right hand', () => {
    actors.adopt(lib)
    // Yaw 16384 looks along +x; a figure's right is then −z.
    const yaw = 16384
    actors.setPlayers([playerSnap(0, 0, 0, { yaw, flags: PF_ALIVE | PF_FLASHLIGHT })], 2, null, 16)
    actors.setEntity(entityAt(0, 0, yaw), [], null, 0, 300)
    scene.updateMatrixWorld(true)
    const ahead = toScene({ x: Math.sin(yawToRad(yaw)), z: Math.cos(yawToRad(yaw)) }, 0)
    const right = toScene({ x: Math.cos(yawToRad(yaw)), z: -Math.sin(yawToRad(yaw)) }, 0)
    const figure = scene.children.find((o) => o.type === 'Group' && o.name !== 'entity')!
    const spot = (root: Object3D, bone: string) => named(root, bone).getWorldPosition(new Vector3())
    expect(spot(figure, 'flashlight').dot(ahead)).toBeGreaterThan(0.2)
    expect(spot(figure, 'flashlight').dot(right)).toBeGreaterThan(0.1)
    expect(spot(scene.getObjectByName('entity')!, 'eyes').dot(ahead)).toBeGreaterThan(0.15)
  })

  it('see from where the camera of a spectator is', () => {
    const player = rig('player')
    // The head bone starts 10 cm below the eyes.
    const eyes = (clip: string) => {
      pose(player, clip, 0)
      return named(player.root, 'head').localToWorld(new Vector3(0, 0.1, 0)).y
    }
    expect(Math.abs(eyes('idle') - EYE_STAND)).toBeLessThan(0.02)
    expect(Math.abs(eyes('crouch_idle') - 1)).toBeLessThan(0.05)
  })

  it.each([['walk', 2.2, 0.56], ['run', 4.5, 0.33], ['crouch_walk', 1.1, 0.6]])('stand firm on the ground in %s at %f m/s', (clip, speed, stance) => {
    const player = rig('player')
    const cycle = 1000 * lib.clips('player').find((c) => c.name === clip)!.duration
    // From flat on the ground until the heel comes up, the ankle moves back as fast as the body goes ahead.
    const [from, to] = [0.24 * stance, 0.48 * stance].map((t) => t * cycle) as [number, number]
    const a = at(pose(player, clip, from), 'foot_l')
    const b = at(pose(player, clip, to), 'foot_l')
    const slip = (b.z - a.z) - (speed * (to - from)) / 1000
    expect(Math.abs(slip)).toBeLessThan(0.02)
    expect(a.y).toBeCloseTo(0.09, 1)
  })

  it('make the entity 2.6 m tall and keep its face where the last scene looks for it', () => {
    const entity = rig('entity')
    pose(entity, 'idle', 0)
    const mesh = named(entity.root, 'entity_body') as SkinnedMesh
    const v = new Vector3()
    const box = new Box3()
    for (let i = 0; i < mesh.geometry.attributes.position!.count; i++) box.expandByPoint(mesh.getVertexPosition(i, v))
    expect(box.max.y).toBeGreaterThan(2.5)
    expect(box.max.y).toBeLessThan(2.7)
    const face = at(pose(entity, 'reach', 800), 'eyes')
    expect(face.y).toBeGreaterThan(2.25)
    expect(face.y).toBeLessThan(2.5)
    // The camera stops 0.75 m from its middle, and it must not end up inside the head.
    expect(-face.z).toBeLessThan(0.5)
    expect(-at(entity, 'fingers_r').z).toBeGreaterThan(0.8)
  })
})
