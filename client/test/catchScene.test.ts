// @vitest-environment jsdom
import { FogExp2, PerspectiveCamera, Quaternion, Scene, type SkinnedMesh, Vector3 } from 'three/webgpu'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CatchScene, type Stagehands } from '../src/game/catchDriver'
import { CATCH_MS, catchPose, holdPose, newPose, openSide, roomiest, type CatchPose, type CatchStart } from '../src/game/catchScene'
import { direct, OPENING, type Seen, type Stage } from '../src/game/director'
import { settings } from '../src/game/settings'
import { setVignette } from '../src/ui/overlay'
import type { GameEvent } from '../src/net/codec'
import { AssetLibrary } from '../src/render/assets'
import type { LensPass } from '../src/render/blood'
import { EntityFigure } from '../src/render/entityFigure'
import { boneOf, modelOf } from '../src/render/rig'
import { TIERS } from '../src/render/tiers'
import { loadCommittedPack } from './glb'

const START: CatchStart = { eye: new Vector3(12, 1.65, -7), yaw: 0.7, floorYaw: 0.9, side: 1, floorY: 0, seed: 5 }
const at = (ms: number, soft = false): CatchPose => catchPose(ms, START, soft, newPose())
const times = Array.from({ length: 251 }, (_, i) => i * 10)

let lib: AssetLibrary
beforeAll(async () => {
  lib = await AssetLibrary.load('/assets/', ['characters'], { createLoader: async () => ({ loadAsync: loadCommittedPack }) })
})
const ghost = (): EntityFigure => {
  const figure = new EntityFigure(TIERS.low)
  figure.wear(modelOf(lib, 'entity')!)
  return figure
}

describe('catchPose', () => {
  it('is black at no time, and lasts exactly 2.5 s', () => {
    expect(times.every((t) => at(t).black === 0)).toBe(true)
    expect([2499.9, 2500, 9000].map((t) => at(t).done)).toEqual([false, true, true])
    expect(at(9000)).toEqual(at(2500))
  })

  it('is the same however it got there, and writes to what it is given', () => {
    const out = newPose()
    const parts = [out.camPos, out.camQuat, out.ghost, out.ghost.pos, out.blood, out.torch, out.look]
    for (const t of times) expect(catchPose(t, START, false, out)).toBe(out)
    expect([out.camPos, out.camQuat, out.ghost, out.ghost.pos, out.blood, out.torch, out.look].every((p, i) => p === parts[i])).toBe(true)
    catchPose(640, START, false, out)
    expect(out).toEqual(at(640))
  })

  it('sprays the lens at 800 ms at once; then it runs, and the pool grows, one way only', () => {
    expect([799, 800].map((t) => at(t).blood.splat)).toEqual([0, 1])
    const runs = times.map((t) => at(t).blood.run)
    const pools = times.map((t) => at(t).blood.pool)
    for (const grows of [runs, pools]) for (let i = 1; i < grows.length; i++) expect(grows[i]!).toBeGreaterThanOrEqual(grows[i - 1]!)
    expect([at(800).blood.run, at(1500).blood.run]).toEqual([0, 1])
    expect([at(1500).blood.pool, at(2500).blood.pool]).toEqual([0, 1])
  })

  it('knocks the camera about for 300 ms, less and less, and differently each time', () => {
    const still = (t: number) => at(t, true).camPos
    const off = (t: number, seed = 5) => {
      const p = catchPose(t, { ...START, seed }, false, newPose()).camPos.clone().sub(still(t))
      // The soft one stands further back.
      return p.sub(at(0).camPos.clone().sub(still(0)))
    }
    expect(off(0).length()).toBeLessThan(1e-9)
    const early = Math.max(...[50, 100].map((t) => off(t).length()))
    expect(early).toBeGreaterThan(0.005)
    expect(off(299).length()).toBeLessThan(early / 2)
    expect(off(75).distanceTo(off(75, 6))).toBeGreaterThan(0.001)
  })

  const degrees = (radians: number) => (radians * 180) / Math.PI
  /** How far the picture is tilted. */
  const tilt = (p: CatchPose) => degrees(Math.acos(new Vector3(0, 1, 0).applyQuaternion(p.camQuat).y))

  it.each([false, true])('does not step at the grab (soft: %s)', (soft) => {
    expect(at(299, soft).camPos.distanceTo(at(301, soft).camPos)).toBeLessThan(0.03)
    expect(degrees(at(299, soft).camQuat.angleTo(at(301, soft).camQuat))).toBeLessThan(4)
  })

  it('does not let go of the face before the hands are there', () => {
    for (let t = 0; t <= 430; t += 10) expect(at(t).camPos.distanceTo(at(t).look)).toBeLessThan(0.24)
  })

  it('drops the player on the side of their head by 1.5 s, and then lets them see that it is a floor', () => {
    expect(at(1500).camPos.y).toBeCloseTo(0.12, 2)
    expect(tilt(at(1500))).toBeGreaterThan(70)
    const end = at(2500)
    expect(end.camPos.y).toBeCloseTo(0.12, 2)
    expect(tilt(end)).toBeLessThan(35)
    // Low, and never through the floor.
    expect(Math.min(...times.map((t) => at(t).camPos.y))).toBeGreaterThan(0.05)
  })

  /** Where something is in the picture, in tangents to the right and up from its middle; `z` is how far ahead. */
  const inPicture = (what: Vector3, p: CatchPose) => {
    const v = what.clone().sub(p.camPos).applyQuaternion(p.camQuat.clone().invert())
    return { x: v.x / -v.z, y: v.y / -v.z, z: -v.z }
  }

  it.each([
    [1, 60],
    [-1, 60],
    // Between two walls the torch lies nearly ahead, and shines after the ghost: it is still in the light at the end.
    [0.4, 28],
  ])('leaves the torch lit on the floor in the picture, and the ghost walks through its beam (side %d)', (side, ends) => {
    const pose = (t: number) => catchPose(t, { ...START, side }, false, newPose())
    const end = pose(2500)
    expect(end.torch.pos.y).toBeLessThan(0.05)
    expect(end.torch.pitch).toBeCloseTo(0, 6)
    const torch = inPicture(end.torch.pos, end)
    expect(torch.z).toBeGreaterThan(0.5)
    expect(Math.hypot(torch.x, torch.y)).toBeLessThan(0.65)
    // Degrees between the beam and the way from the torch to the ghost.
    const off = (t: number) => {
      const p = pose(t)
      const to = p.ghost.pos.clone().sub(p.torch.pos).setY(0)
      return degrees(to.angleTo(new Vector3(Math.sin(p.torch.yaw), 0, -Math.cos(p.torch.yaw))))
    }
    const walk = times.filter((t) => t >= 1500).map(off)
    // Straight across the middle of it, from one side; it is 32 degrees wide to either.
    expect(walk[0]!).toBeGreaterThan(32)
    expect(Math.min(...walk)).toBeLessThan(10)
    expect(walk.filter((a) => a < 25).length * 10).toBeGreaterThanOrEqual(150)
    expect(walk.at(-1)!).toBeGreaterThan(ends)
    expect(end.ghost.clip).toBe('glide')
    expect(end.ghost.pos.distanceTo(end.camPos)).toBeGreaterThan(pose(1520).ghost.pos.distanceTo(end.camPos) + 1)
  })

  // More of its light, in a tenth of a second, than this much.
  it.each([[false, 0.26], [true, 0.16]])('has the torch come up on the floor slowly, and slower when asked (soft: %s)', (soft, most) => {
    const lit = (t: number) => at(t, soft).torch.lit
    expect(lit(2500)).toBeGreaterThan(5 * lit(1500))
    for (let t = 0; t <= 2400; t += 10) {
      expect(lit(t + 10)).toBeGreaterThanOrEqual(lit(t))
      expect((lit(t + 100) - lit(t)) / lit(2500), `at ${t}`).toBeLessThan(most)
    }
  })

  it('has the torch turn over in front of the falling player', () => {
    const seen = [1000, 1100, 1150, 1350, 1400, 1450].map((t) => inPicture(at(t).torch.pos, at(t)))
    for (const p of seen) {
      expect(p.z).toBeGreaterThan(0.2)
      expect(Math.abs(p.y)).toBeLessThan(0.9)
    }
    expect(Math.abs(at(1000).torch.pitch - at(1400).torch.pitch)).toBeGreaterThan(3)
  })

  it('is softer when asked: a fade, further off, no knocks and no blood, but the same end', () => {
    expect([0, 125, 250].map((t) => at(t, true).black)).toEqual([1, 0.5, 0])
    for (const t of times) {
      const { splat, run, pool } = at(t, true).blood
      expect([splat, run, pool]).toEqual([0, 0, 0])
    }
    const spot = at(0, true).camPos
    expect(times.filter((t) => t < 300).every((t) => at(t, true).camPos.distanceTo(spot) < 1e-9 && at(t, true).roll === 0)).toBe(true)
    const away = (soft: boolean) => at(0, soft).camPos.distanceTo(at(0, soft).look)
    expect(away(false) / away(true)).toBeCloseTo(0.7, 1)
    const [soft, full] = [at(2500, true), at(2500)]
    expect(soft.camPos.distanceTo(full.camPos)).toBeLessThan(1e-6)
    expect(soft.camQuat.angleTo(full.camQuat)).toBeLessThan(1e-6)
    for (const same of ['ghost', 'torch', 'dark', 'vignette', 'fov', 'done'] as const) expect(soft[same]).toEqual(full[same])
    expect(full.blood.pool).toBe(1)
  })

  it('never moves far in one frame when asked not to: neither the camera nor the face', () => {
    const size = (t: number) => 1 / at(t, true).camPos.distanceTo(at(t, true).look)
    for (let t = 0; t + 33 <= 2500; t++) {
      expect(at(t, true).camPos.distanceTo(at(t + 33, true).camPos), `camera at ${t}`).toBeLessThan(0.06)
      // Until it lets go and turns away.
      if (t + 33 <= 1190) expect(Math.abs(size(t + 33) / size(t) - 1), `face at ${t}`).toBeLessThan(0.12)
      expect(at(t, true).ghost.pos.distanceTo(at(t + 33, true).ghost.pos), `ghost at ${t}`).toBeLessThan(0.12)
    }
  })

  it('turns the head gently when asked, and lets it down slowly', () => {
    const turn = (from: number, to: number, soft: boolean) => degrees(at(from, soft).camQuat.angleTo(at(to, soft).camQuat))
    expect(turn(799, 880, false)).toBeGreaterThan(45)
    expect(Math.abs(degrees(at(1200, true).wrench))).toBeLessThanOrEqual(20)
    for (let t = 800; t < 1200; t += 10) expect(Math.abs(at(t, true).wrench) - Math.abs(at(t - 10, true).wrench)).toBeLessThan((20 / 250) * 10 * (Math.PI / 180) * 1.5)
    const falling = (soft: boolean) => times.filter((t) => t > 800 && t < 2500 && at(t, soft).camPos.y < at(t - 10, soft).camPos.y - 0.002)
    expect(falling(true).length * 10).toBeGreaterThanOrEqual(480)
    // It comes to rest instead of hitting the floor.
    expect(at(2160, true).camPos.y - at(2200, true).camPos.y).toBeLessThan(0.03)
    expect(tilt(at(2200, true))).toBeLessThan(35)
  })
})

describe('holdPose', () => {
  const held = (ms: number, soft = false, kick = 0) => holdPose(ms, ms / 4000, kick, START, soft, newPose())
  const every = Array.from({ length: 401 }, (_, i) => i * 10)

  it.each([false, true])('stays with its face for as long as it lasts, and has no blood, no fall and no kill in it (soft: %s)', (soft) => {
    for (const t of every) {
      const p = held(t, soft)
      expect([p.ghost.clip, p.blood.splat, p.blood.pool, p.done]).toEqual(['scream', 0, 0, false])
      expect(p.camPos.distanceTo(p.look)).toBeGreaterThan(0.15)
      expect(p.camPos.distanceTo(p.look)).toBeLessThan(0.4)
      expect(p.camPos.y).toBeGreaterThan(1.9)
    }
  })

  it('shakes, and jerks with each press, but not in the softer form', () => {
    const moves = (soft: boolean) => Math.max(...every.slice(40).map((t) => held(t, soft).camPos.distanceTo(held(t - 10, soft).camPos)))
    expect(moves(false)).toBeGreaterThan(0.0005)
    expect(moves(true)).toBeLessThan(1e-9)
    expect(held(900, false, 1).camPos.distanceTo(held(900).camPos)).toBeGreaterThan(0.02)
    expect(held(900, true, 1).camPos.distanceTo(held(900, true).camPos)).toBe(0)
    expect(held(900, true, 1).roll).toBe(0)
  })
})

describe('roomiest', () => {
  it('keeps to the way it is asked for if there is room, and else takes the nearest that has', () => {
    expect(roomiest({ x: 0, z: 0 }, 1, () => false)).toBe(1)
    // A corridor along x: scene +x is a quarter turn.
    const corridor = (p: { z: number }) => Math.abs(p.z) > 0.7
    expect(Math.abs(Math.sin(roomiest({ x: 0, z: 0 }, 0.3, corridor)))).toBeGreaterThan(0.95)
    expect(roomiest({ x: 0, z: 0 }, 1, () => true)).toBe(1)
  })
})

describe('openSide', () => {
  it('puts the torch where there is no wall, and near the middle if there is one on both sides', () => {
    expect(openSide({ x: 0, z: 0 }, 0, () => false)).toBe(1)
    expect(openSide({ x: 0, z: 0 }, 0, (p) => p.x < -0.2)).toBe(-1)
    expect(openSide({ x: 0, z: 0 }, 0, () => true)).toBe(0.4)
  })
})

/** Everything the scene touches, and a clock to turn. */
function theatre(entity: Stagehands['entity'] = ghost(), lens: LensPass | null = null) {
  let now = 5000
  const scene = new Scene()
  scene.fog = new FogExp2(0, 0.06)
  const camera = new PerspectiveCamera(75, 16 / 9, 0.05, 200)
  const order: string[] = []
  /** When the later sounds were timed, and to what moment of the scene. */
  const rests: { at: number; into: number }[] = []
  const lights = { setPower: vi.fn(), layFlashlight: vi.fn() }
  const post = { setDark: vi.fn(), lens }
  const setBlack = vi.fn()
  const showCover = vi.fn()
  const after = vi.fn(() => void order.push('after'))
  const driver = new CatchScene({
    scene, camera, entity, lights, post, setBlack, showCover, play: (kind, _, into) => (order.push(kind), void (kind === 'catchRest' && rests.push({ at: now, into: into! }))), blocked: () => false,
    clock: () => (order.push('clock'), now),
  })
  const caught = { eye: new Vector3(12, 1.65, -7), yaw: 2, ghost: new Vector3(12.8, 0, -7.4) }
  const go = () => driver.start(caught, after)
  const wait = (ms: number) => ((now += ms), driver.frame())
  const restored = () => {
    expect(driver.active).toBe(false)
    expect([camera.fov, camera.near, (scene.fog as FogExp2).density]).toEqual([75, 0.05, 0.06])
    expect(lights.setPower.mock.lastCall).toEqual([1])
    expect(post.setDark.mock.lastCall).toEqual([0])
    expect(setBlack.mock.lastCall).toEqual([0])
    // No curtain between them from the first frame to the last.
    expect(showCover.mock.calls.slice(-2)).toEqual([[false], [true]])
    expect(document.getElementById('lens-blood')).toBeNull()
    expect(document.getElementById('red-edge')).toBeNull()
    expect(scene.getObjectByName('catch floor')!.visible).toBe(false)
    expect(order.filter((o) => o === 'catchOver')).toHaveLength(order.filter((o) => o.startsWith('catchSting')).length)
  }
  return { rests, post, driver, camera, scene, entity, order, after, caught, go, wait, restored, now: () => now }
}

beforeEach(() => {
  // jsdom has no canvas; the overlay is still there and counted.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  settings.reduceIntensity = false
  setVignette(0)
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

/** The share of the picture's height from its brow to its chin, by the points of the committed model as they are posed. */
function browToChin({ camera, entity }: { camera: PerspectiveCamera; entity: unknown }): number {
  const { group } = entity as EntityFigure
  const mesh = boneOf(group, 'entity_body') as SkinnedMesh
  group.updateMatrixWorld(true)
  camera.updateMatrixWorld()
  const rest = mesh.geometry.attributes.position!
  const [low, high] = [new Vector3(), new Vector3()]
  let [bottom, top] = [Infinity, -Infinity]
  const p = new Vector3()
  for (let i = 0; i < rest.count; i++) {
    // The middle of the front of its skull, below where `closeUp` lets it sink into the dark. It is modelled facing −z.
    if (rest.getZ(i) > -0.18 || Math.abs(rest.getX(i)) > 0.05 || rest.getY(i) > 2.415 || rest.getY(i) < 2.13) continue
    mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld).project(camera)
    if (p.y < bottom) (bottom = p.y), low.copy(p)
    if (p.y > top) (top = p.y), high.copy(p)
  }
  return (high.y - low.y) / 2
}

describe('the first frame', () => {
  it('is its face: near, straight ahead, and filling the picture', () => {
    const t = theatre()
    t.go()
    t.wait(0)
    t.camera.updateMatrixWorld()
    const face = (t.entity as EntityFigure).facePoint(new Vector3())
    const mouth = (t.entity as EntityFigure).mouthPoint(new Vector3())
    const middle = face.clone().add(mouth).multiplyScalar(0.5).applyMatrix4(t.camera.matrixWorldInverse)
    expect(middle.length()).toBeLessThan(0.3)
    expect((Math.atan2(Math.hypot(middle.x, middle.y), -middle.z) * 180) / Math.PI).toBeLessThan(4)
    const share = face.project(t.camera).distanceTo(mouth.project(t.camera).setZ(face.z)) / 2
    expect(share).toBeGreaterThan(0.3)
    expect(browToChin(t)).toBeGreaterThan(0.75)
    expect((t.entity as EntityFigure).skin.opacity).toBe(1)
  })

  it('stays as large until its hands come, which close from both sides over the lens', () => {
    const t = theatre()
    t.go()
    t.wait(0)
    const apart: number[] = []
    for (let ms = 10; ms < 800; ms += 10) {
      t.wait(10)
      if (ms % 50 === 0 && ms <= 430) expect(browToChin(t)).toBeGreaterThan(0.75)
      if (ms < 560) continue
      t.camera.updateMatrixWorld()
      const hands = ['hand_l', 'hand_r'].map((name) =>
        boneOf((t.entity as EntityFigure).group, name)!.getWorldPosition(new Vector3()).applyMatrix4(t.camera.matrixWorldInverse))
      expect(hands[0]!.x * hands[1]!.x).toBeLessThan(0)
      for (const hand of hands) {
        expect(-hand.z).toBeGreaterThan(0.05)
        expect(-hand.z).toBeLessThan(0.25)
      }
      apart.push(hands[0]!.distanceTo(hands[1]!))
    }
    expect(apart.at(-1)!).toBeLessThan(0.35)
    expect(apart.at(-1)!).toBeLessThan(0.6 * apart[0]!)
  })
})

describe('CatchScene', () => {
  it.each([
    ['10 fps', [0, ...Array<number>(30).fill(100)]],
    ['a hitch of 700 ms once it runs', [0, 16, 700, ...Array<number>(130).fill(16)]],
  ])('ends within a frame of 2.5 s at %s, and never goes back', (_, steps) => {
    const entity = ghost()
    const shown: number[] = []
    const { play } = entity
    vi.spyOn(entity, 'play').mockImplementation((clip, o) => {
      shown.push((clip === 'kill' ? 300 : -1000 / 15) + 1000 * o!.at!)
      play.call(entity, clip, o)
    })
    const t = theatre(entity)
    t.go()
    const began = t.now()
    let frames = 0
    for (const ms of steps) {
      if (!t.wait(ms)) break
      frames++
    }
    const longest = steps.at(-1)!
    expect(t.now() - began).toBeGreaterThanOrEqual(CATCH_MS.end)
    expect(t.now() - began).toBeLessThanOrEqual(CATCH_MS.end + longest)
    expect(frames).toBeGreaterThan(20)
    expect(t.after).toHaveBeenCalledTimes(1)
    for (let i = 1; i < shown.length; i++) expect(shown[i]!).toBeGreaterThan(shown[i - 1]!)
    t.restored()
  })

  it('poses the ghost by the time of the scene, whatever the frames were like', () => {
    const pose = (steps: number[]) => {
      const t = theatre()
      t.go()
      for (const ms of steps) t.wait(ms)
      return boneOf((t.entity as EntityFigure).group, 'hand_r')!.getWorldPosition(new Vector3())
    }
    expect(pose([0, 10, 690]).distanceTo(pose([0, ...Array<number>(70).fill(10)]))).toBeLessThan(1e-4)
  })

  it.each([
    ['between the first picture and the second', [0, 700]],
    ['before the first picture', [700, 0]],
  ])('gives the face its time after 700 ms lost %s', (_, lost) => {
    const entity = ghost()
    const play = vi.spyOn(entity, 'play')
    const t = theatre(entity)
    t.go()
    const began = t.now()
    for (const ms of lost) t.wait(ms)
    let held = 0
    while (play.mock.lastCall![0] === 'scream') {
      t.wait(10)
      held += 10
    }
    expect(held).toBeGreaterThanOrEqual(280)
    // What is heard later comes when it is seen.
    expect(t.rests).toHaveLength(1)
    const { at: asked, into } = t.rests[0]!
    expect(Math.abs(asked - 1000 * into - (began + 700))).toBeLessThan(80)
    while (t.driver.active) t.wait(10)
    expect(t.now() - began).toBeGreaterThanOrEqual(CATCH_MS.end + 700)
    expect(t.now() - began).toBeLessThanOrEqual(CATCH_MS.end + 700 + 10)
    expect(t.after).toHaveBeenCalledTimes(1)
    t.restored()
  })

  it('makes up for a second at most, and is then over at once', () => {
    for (const lost of [[0, 5000], [5000]]) {
      const t = theatre()
      t.go()
      for (const ms of lost) t.wait(ms)
      expect(t.driver.active).toBe(false)
      expect(t.wait(16)).toBe(false)
      expect(t.after).toHaveBeenCalledTimes(1)
      t.restored()
    }
    // Lost twice over, it is still one second in all.
    const t = theatre()
    t.go()
    const began = t.now()
    for (const ms of [800, 800]) t.wait(ms)
    while (t.driver.active) t.wait(10)
    expect(t.now() - began).toBeLessThanOrEqual(CATCH_MS.end + 1000 + 10)
  })

  it('takes the canvas when the pass is gone in the middle of it', () => {
    const lens = { grow: vi.fn(), show: vi.fn(), dispose: vi.fn() }
    const t = theatre(ghost(), lens as unknown as LensPass)
    t.go()
    for (let i = 0; i < 100; i++) t.wait(10)
    expect(document.getElementById('lens-blood')).toBeNull()
    t.post.lens = null
    t.wait(10)
    expect(document.getElementById('lens-blood')).not.toBeNull()
    t.driver.end()
    t.restored()
  })

  it('starts the sound, then the clock', () => {
    const t = theatre()
    t.go()
    expect(t.order.slice(0, 2)).toEqual(['catchSting', 'clock'])
  })

  it('does not start over while it plays', () => {
    const t = theatre()
    t.go()
    t.wait(1000)
    t.go()
    expect(t.order.filter((o) => o === 'catchSting')).toHaveLength(1)
    t.wait(2500)
    expect(t.after).toHaveBeenCalledTimes(1)
  })

  it.each([0, 200, 700, 1200, 2000])('puts everything back when it is cut short after %d ms', (ms) => {
    const entity = ghost()
    const near = vi.spyOn(entity, 'closeUp')
    const t = theatre(entity)
    t.go()
    t.wait(0)
    t.wait(0)
    t.wait(ms)
    t.driver.dispose()
    t.driver.end()
    expect(t.after).toHaveBeenCalledTimes(1)
    expect(near.mock.lastCall).toEqual([0])
    expect(entity.group.visible).toBe(false)
    t.restored()
  })

  it('lets the camera lie where it fell for whatever comes after', () => {
    const t = theatre()
    t.go()
    for (let i = 0; i < 249; i++) t.wait(10)
    const lying = t.camera.position.clone()
    let there: Vector3 | null = null
    t.after.mockImplementation(() => void (there = t.camera.position.clone()))
    t.wait(100)
    expect(lying.y).toBeLessThan(0.15)
    expect(there).toEqual(lying)
  })

  it('works on the plain figure, face first too', () => {
    const plain = new EntityFigure(TIERS.low)
    const t = theatre(plain)
    t.go()
    t.wait(0)
    const face = plain.facePoint(new Vector3()).add(plain.mouthPoint(new Vector3())).multiplyScalar(0.5)
    expect(face.distanceTo(t.camera.position)).toBeLessThan(0.3)
    const ahead = new Vector3(0, 0, -1).applyQuaternion(t.camera.getWorldQuaternion(new Quaternion()))
    expect(ahead.dot(face.sub(t.camera.position).normalize())).toBeGreaterThan(0.99)
  })

  it('asks for the softer form when it starts, not later', () => {
    const t = theatre()
    settings.reduceIntensity = true
    t.go()
    settings.reduceIntensity = false
    expect(t.order).toContain('catchStingSoft')
    const pool = t.scene.getObjectByName('catch blood')!
    for (let i = 0; i < 240; i++) {
      t.wait(10)
      expect(pool.visible).toBe(false)
    }
    expect(document.getElementById('lens-blood')).toBeNull()
    // The edges close in all the same, but not in red.
    expect(document.getElementById('red-edge')!.style.background).not.toContain('58')
    t.wait(5000)
    t.go()
    expect(t.order).toContain('catchSting')
    for (let i = 0; i < 100; i++) t.wait(10)
    expect(document.getElementById('lens-blood')).not.toBeNull()
    expect(document.getElementById('red-edge')!.style.background).toContain('58')
  })

  it('uses the pass where there is one, and the canvas otherwise', () => {
    const lens = { grow: vi.fn(), show: vi.fn(), dispose: vi.fn() }
    const t = theatre(ghost(), lens as unknown as LensPass)
    t.go()
    for (let i = 0; i < 100; i++) t.wait(10)
    expect(lens.show.mock.lastCall![0]).toBe(1)
    expect(document.getElementById('lens-blood')).toBeNull()
    t.driver.end()
    expect(lens.show.mock.lastCall).toEqual([0, 0])
  })
})

describe('CatchScene while it only holds them', () => {
  const hold = (t: ReturnType<typeof theatre>, ms: number) => {
    for (let i = 0; i < ms; i += 20) {
      t.wait(20)
      t.driver.holdFrame(i / 4000)
    }
  }

  it.each([[false, 'grab', 'strain'], [true, 'grabSoft', 'strainSoft']])('shows its face, and puts everything back when they are loose (soft: %s)', (soft, grab, strain) => {
    settings.reduceIntensity = soft
    const t = theatre()
    t.driver.hold(t.caught)
    hold(t, 2000)
    expect([t.driver.held, t.driver.active]).toEqual([true, false])
    expect(t.camera.position.distanceTo(new Vector3(12, 1.65, -7))).toBeLessThan(1)
    expect(document.getElementById('lens-blood')).toBeNull()
    t.driver.strain()
    t.driver.letGo()
    expect(t.driver.held).toBe(false)
    t.restored()
    expect(t.order.filter((o) => o !== 'clock')).toEqual([grab, strain])
    expect(t.after).not.toHaveBeenCalled()
  })

  it('goes over into the catch without letting go of the picture in between, and that ends as ever', () => {
    const t = theatre()
    t.driver.hold(t.caught)
    hold(t, 1000)
    const from = t.camera.position.clone()
    t.go()
    expect([t.driver.held, t.driver.active]).toEqual([false, true])
    t.wait(10)
    expect(t.camera.position.distanceTo(from)).toBeLessThan(0.25)
    t.wait(3000)
    t.wait(3000)
    t.restored()
    expect(t.after).toHaveBeenCalledOnce()
  })

  it('is not ended by news that nobody is caught', () => {
    const t = theatre()
    t.driver.hold(t.caught)
    t.driver.cue(null, () => t.caught, t.after)
    expect(t.driver.held).toBe(true)
    t.driver.end()
    expect(t.driver.held).toBe(false)
  })
})

describe('with the director', () => {
  const ME = 2
  const caught: GameEvent = { kind: 'caught', player: ME }
  let stage: Stage
  let t: ReturnType<typeof theatre>
  const frame = (ms: number, over: Partial<Seen> = {}) => {
    t.wait(ms)
    const next = direct(stage, { now: t.now(), epoch: 1, live: true, me: ME, phase: 2, outcome: 'inside', events: [], shown: t.driver.shown, ...over })
    if (next !== stage) {
      stage = next
      t.driver.cue(stage.scene?.kind === 'caught' ? stage.scene.since : null, () => t.caught, t.after)
    }
    t.driver.frame()
  }
  const stings = () => t.order.filter((o) => o === 'catchSting').length
  const out = { outcome: 'caught' } as const

  beforeEach(() => {
    t = theatre()
    stage = OPENING
    frame(0)
    frame(16)
  })

  it.each([
    ['the event', { events: [caught] }, out],
    ['the snapshot', out, { ...out, events: [caught] }],
  ])('plays once when %s comes first', (_, first, second) => {
    frame(16, first)
    expect(t.driver.active).toBe(true)
    frame(16, second)
    for (let i = 0; i < 200; i++) frame(16, out)
    expect(stage.scene).toBeNull()
    expect([stings(), t.after.mock.calls.length]).toEqual([1, 1])
    t.restored()
  })

  it('does not start again when something else is staged just after its end', () => {
    frame(16, { events: [caught] })
    // The scene's clock may be a frame ahead of the director's.
    for (let i = 0; i < 300; i++) t.wait(10)
    expect(t.driver.active).toBe(false)
    stage = { ...stage, failing: null }
    t.driver.cue(stage.scene!.since, () => t.caught, t.after)
    expect(stings()).toBe(1)
  })

  it('waits for a scene that began late, but not for ever', () => {
    frame(16, { events: [caught] })
    frame(900, out)
    // Past the 2.5 s that it would otherwise have taken.
    for (let i = 0; i < 180; i++) frame(10, out)
    expect([t.driver.active, stage.scene !== null]).toEqual([true, true])
    for (let i = 0; i < 90; i++) frame(10, out)
    expect([t.driver.active, stage.scene]).toEqual([false, null])
    expect(t.after).toHaveBeenCalledTimes(1)
    const stuck = { ...stage, scene: { kind: 'caught', since: t.now(), secondsLeft: null } } as const
    const later = (ms: number) => direct(stuck, { now: t.now() + ms, epoch: 1, live: true, me: ME, phase: 2, outcome: 'caught', events: [] }).scene
    expect([later(3999) === null, later(4000)]).toEqual([false, null])
  })

  it('plays nothing that happened while the page was hidden', () => {
    frame(60_000, { epoch: 2, live: false, ...out, events: [caught] })
    frame(16, { epoch: 3, ...out })
    frame(16, { epoch: 3, ...out })
    expect(stings()).toBe(0)
  })

  it('ends on a reconnect, hands on once, and does not play again', () => {
    frame(16, { events: [caught] })
    frame(16, out)
    frame(900, out)
    frame(16, { ...out, epoch: 2, live: false })
    expect(t.after).toHaveBeenCalledTimes(1)
    t.restored()
    for (let i = 0; i < 5; i++) frame(16, { ...out, epoch: 3, events: i === 1 ? [caught] : [] })
    expect(stings()).toBe(1)
  })
})
