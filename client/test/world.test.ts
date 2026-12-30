import maze9 from '@shared/map/maze-9.json'
import maze11 from '@shared/map/maze-11.json'
import { Box3, InstancedMesh, Light, Mesh, type Object3D, Scene, SpotLight } from 'three/webgpu'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetLibrary } from '../src/render/assets'
import { nextFrame } from '../src/render/dispose'
import { MallLights } from '../src/render/lights'
import { TIERS } from '../src/render/tiers'
import { World } from '../src/render/world'
import { regionsOf } from '../src/render/regions'
import { MallMap } from '../src/sim/map'
import { loadCommittedPack } from './glb'
import { grid } from './grid'

const [first, second] = [MallMap.parse(maze9), MallMap.parse(maze11)]
let kit: AssetLibrary
let scene: Scene
let lights: MallLights
let compile: (things: Object3D) => Promise<void>
const view = () => ({ scene, lights, post: { compile: (things: Object3D) => compile(things) }, tier: 'high' as const })

beforeAll(async () => {
  kit = await AssetLibrary.load('/assets/', ['kit'], { createLoader: async () => ({ loadAsync: loadCommittedPack }) })
})
beforeEach(() => {
  scene = new Scene()
  lights = new MallLights(scene, TIERS.high)
  compile = async () => {}
})

/** Everything drawn under `root`, with a count of how often each thing it is made of gets freed. */
function watch(root: Object3D) {
  const objects: Object3D[] = []
  const freed = new Map<object, number>()
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return
    objects.push(o)
    for (const thing of new Set([o, o.geometry, o.material])) {
      if (freed.has(thing)) continue
      freed.set(thing, 0)
      thing.addEventListener('dispose', () => freed.set(thing, freed.get(thing)! + 1))
    }
  })
  return { objects, freed }
}
/** Once a new maze has been drawn, its lights are planned and the old one is freed, unless there is a kit to wait for. */
const planned = () => nextFrame().then(nextFrame).then(nextFrame)
/** What of a drawn thing has to be freed: instances of their own, or else the merged geometry. */
const owned = (o: Object3D) => (o instanceof InstancedMesh ? o : (o as Mesh).geometry)
const drawn = () => {
  let n = 0
  scene.traverse(() => n++)
  return n
}

describe('World', () => {
  it('frees all of the first map once when the second has been drawn, and leaves nothing of it', async () => {
    const world = new World(view())
    world.install(first, 1)
    const old = watch(scene)
    expect(old.objects.length).toBeGreaterThan(8)
    const bulbs: number[] = []
    scene.traverse((o) => o instanceof Light && bulbs.push(o.id))
    world.install(second, 1)
    expect([...old.freed.values()].every((n) => n === 0)).toBe(true)
    await planned()
    for (const [thing, times] of old.freed) {
      // What is kept for every maze is not freed at all, and only instanced meshes have anything of their own to free.
      if ((thing as Mesh).userData.shared) expect(times).toBe(0)
      else if (!(thing instanceof Mesh) || thing instanceof InstancedMesh) expect(times).toBe(1)
    }
    const now = new Set<Object3D>()
    scene.traverse((o) => now.add(o))
    expect(old.objects.filter((o) => now.has(o))).toEqual([])
    expect([...now].filter((o) => o instanceof Light).map((o) => o.id)).toEqual(bulbs)
    world.install(first, 1)
    expect([...old.freed.values()].every((n) => n <= 1)).toBe(true)
  })

  it('stays the same size however often it is rebuilt, and is empty once disposed', async () => {
    const empty = drawn()
    const world = new World(view(), Promise.resolve(kit))
    await vi.waitFor(() => {
      world.install(first, 9)
      expect(world.ready).toBe(false)
    })
    const sizes: number[] = []
    for (let i = 0; i < 4; i++) {
      world.install(second, i)
      await vi.waitFor(() => expect(world.ready).toBe(true))
      sizes.push(drawn())
    }
    expect(scene.getObjectByName('breaker_box')).toBeDefined()
    expect(new Set(sizes).size).toBe(1)
    world.dispose()
    expect(drawn()).toBe(empty)
  })

  it('leaves the library its own, and frees models that come too late', async () => {
    const wall = kit.piece('wall_panel_b')!
    const lost = vi.fn()
    wall.geometry.addEventListener('dispose', lost)
    wall.material.addEventListener('dispose', lost)
    let done: () => void = () => {}
    let late: ReturnType<typeof watch> | undefined
    compile = (things) => {
      late ??= watch(things)
      return new Promise((resolve) => (done = resolve))
    }
    const world = new World(view(), Promise.resolve(kit))
    world.install(first, 1)
    await vi.waitFor(() => expect(late).toBeDefined())
    const finishFirst = done
    compile = async () => {}
    world.install(second, 1)
    finishFirst()
    await vi.waitFor(() => expect(world.ready).toBe(true))
    await vi.waitFor(() => expect(late!.objects.every((o) => late!.freed.get(owned(o)) === 1)).toBe(true))
    expect(scene.children.filter((o) => o.name.startsWith('region '))).toHaveLength(regionsOf(second).length)
    world.dispose()
    expect(lost).not.toHaveBeenCalled()
  })

  it('leaks no region of a maze that is replaced halfway through being dressed, whichever it was at', async () => {
    const empty = drawn()
    const world = new World(view(), Promise.resolve(kit))
    const made: ReturnType<typeof watch>[] = []
    const total = regionsOf(first).length + 1
    for (let stopAt = 1; stopAt <= total; stopAt++) {
      let n = 0
      compile = async (things) => {
        made.push(watch(things))
        if (++n === stopAt) world.install(second, stopAt)
      }
      world.install(first, stopAt)
      await vi.waitFor(() => expect(world.ready).toBe(true))
      await vi.waitFor(() => expect(scene.getObjectByName('walls')).toBeUndefined())
    }
    compile = async () => {}
    world.dispose()
    expect(drawn()).toBe(empty)
    expect(made.length).toBeGreaterThan(total * 2)
    for (const { objects, freed } of made) for (const o of objects) expect(freed.get(owned(o)), o.name || o.type).toBe(1)
    expect(made.some(({ objects }) => objects.some((o) => !(o instanceof InstancedMesh)))).toBe(true)
  })

  it('lights the room of a breaker and bakes the shadows afresh, once per change, and starts each maze without', async () => {
    const world = new World(view())
    world.setBreakers(1)
    world.install(first, 1)
    const bake = vi.spyOn(lights, 'rebakeStatic')
    const power = vi.spyOn(lights, 'setPowered')
    world.setBreakers(0)
    expect(bake).not.toHaveBeenCalled()
    await planned()
    world.setBreakers(0b10)
    world.setBreakers(0b10)
    expect(power.mock.calls).toEqual([[0b10]])
    expect(bake).toHaveBeenCalledTimes(1)
    const near = first.lights.find((at) => first.roomAt(at) === first.roomAt(first.breakers[1]!))!
    const glow = (timeMs = 5000) => {
      lights.update(timeMs, near, null, 0)
      return Math.max(...scene.children.filter((o) => o instanceof SpotLight && o.name.startsWith('tube') && o.position.x === near.x && o.position.z === -near.z).map((o) => (o as SpotLight).intensity), 0)
    }
    glow()
    expect(glow(6000)).toBeGreaterThan(5)
    world.install(first, 1)
    expect(glow()).toBe(0)
    await planned()
    expect(glow(9000)).toBe(0)
  })

  it('has a dead sign over the exit until its door starts to move', () => {
    const world = new World(view())
    world.install(first, 1)
    const light = () => (scene.getObjectByName('exit light') as Light).intensity
    world.setDoors(1, 0)
    expect(light()).toBe(0)
    world.setDoors(1, 0.01)
    expect(light()).toBeGreaterThan(0)
    expect(scene.getObjectByName('exit')!.visible).toBe(true)
    world.install(second, 1)
    expect(light()).toBe(0)
  })

  it.each(['grey', 'kit'])('rolls its %s doors up into the ceiling, each on its own', async (kind) => {
    const world = new World(view(), kind === 'kit' ? Promise.resolve(kit) : null)
    expect([world.gate, world.exitDoor]).toEqual([null, null])
    world.setDoors(1, 1)
    world.install(first, 1)
    if (kind === 'kit') await vi.waitFor(() => expect(world.gate!.getObjectByName('gate_shutter')).toBeDefined())
    const span = (o: Object3D) => {
      const { min, max } = new Box3().setFromObject(o)
      return [+min.y.toFixed(2), +max.y.toFixed(2)]
    }
    world.setDoors(0, 0)
    expect([span(world.gate!), span(world.exitDoor!)]).toEqual([[0, 3.6], [0, 3.6]])
    const bake = vi.spyOn(lights, 'rebakeStatic')
    world.setDoors(0.5, 0)
    expect(span(world.gate!)).toEqual([1.8, 3.6])
    expect(bake).not.toHaveBeenCalled()
    world.setDoors(1, 0)
    expect([world.gate!.visible, world.exitDoor!.visible]).toEqual([false, true])
    expect(bake).toHaveBeenCalledTimes(1)
    world.setDoors(1, 1)
    world.setDoors(1, 1)
    expect(world.exitDoor!.visible).toBe(false)
    expect(bake).toHaveBeenCalledTimes(2)
  })
})

it('is dressed when a kit that failed at first comes with a later maze, whether that has been drawn yet or not', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  let there = false
  const lib = await AssetLibrary.load('/assets/', ['kit'], {
    createLoader: async () => ({ loadAsync: (url) => (there ? loadCommittedPack(url) : Promise.reject(new Error('late'))) }),
  })
  warn.mockRestore()
  const world = new World(view(), Promise.resolve(lib))
  world.install(first, 1)
  await planned()
  expect([world.ready, scene.getObjectByName('breaker_box')]).toEqual([true, undefined])
  there = true
  expect(await lib.retry()).toEqual(['kit'])
  world.adopt(lib)
  await vi.waitFor(() => expect(scene.getObjectByName('breaker_box')).toBeDefined())
  await vi.waitFor(() => expect(world.ready).toBe(true))
  expect(scene.getObjectsByProperty('name', 'fixtures')).toHaveLength(1)
  world.dispose()
})

it('says once, and loudly enough to be found, that a breaker has no wall to hang on', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const world = new World(view())
  world.install(grid('######', '#P...#', '#....#', '#..B.#', '#....#', '#....#', '######'), 1)
  world.setBreakers(1)
  world.setBreakers(0)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls[0]![0]).toContain('breakers with no wall')
  warn.mockRestore()
})

it('shows nothing in grey that the kit is about to bring, but has it all once dressed, thrown breakers too', async () => {
  const world = new World(view(), Promise.resolve(kit))
  world.install(first, 1)
  await vi.waitFor(() => expect(scene.getObjectByName('breaker_box')).toBeDefined())
  await vi.waitFor(() => expect(world.ready).toBe(true))
  world.install(second, 1)
  expect(world.ready).toBe(false)
  expect(scene.getObjectByName('cover')).toBeUndefined()
  expect(scene.getObjectByName('breakers')!.visible).toBe(false)
  world.setBreakers(1)
  world.setDoors(1, 1)
  await vi.waitFor(() => expect(world.ready).toBe(true))
  expect(scene.getObjectByName('breakers')!.visible).toBe(true)
  expect(scene.getObjectsByProperty('name', 'breaker_box')).toHaveLength(1)
  expect(scene.getObjectByName('exit_sign')!.visible).toBe(true)
  expect(scene.children.some((o) => o.name === 'rest' && o.children.some((c) => c.userData.passable))).toBe(true)
})

it('takes the hanging cover out of sight and back, also while the kit is on its way, and hangs it in a new maze', async () => {
  const world = new World(view(), Promise.resolve(kit))
  const shown = () => {
    const out: boolean[] = []
    scene.traverse((o) => o.userData.passable && out.push(o.visible))
    return out
  }
  world.install(first, 1)
  world.showCover(false)
  await vi.waitFor(() => expect(scene.getObjectByName('breaker_box')).toBeDefined())
  await vi.waitFor(() => expect(world.ready).toBe(true))
  expect(shown().length).toBeGreaterThan(0)
  expect(shown()).not.toContain(true)
  world.showCover(true)
  expect(shown()).not.toContain(false)
  world.showCover(false)
  world.install(second, 1)
  await vi.waitFor(() => expect(world.ready).toBe(true))
  expect(shown().length).toBeGreaterThan(0)
  expect(shown()).not.toContain(false)
})
