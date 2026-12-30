import { Group, Mesh, MeshStandardMaterial, BufferGeometry, AnimationClip, Bone, Matrix4, Texture, Vector3, VectorKeyframeTrack } from 'three/webgpu'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetLibrary, instancePiece, loadAssets, placePiece, type LoadedPack, type PackLoader } from '../src/render/assets'
import { toScene } from '../src/render/coords'
import { loadCommittedPack } from './glb'

const material = () => new MeshStandardMaterial({ map: new Texture(), roughnessMap: new Texture() })

function node(name: string, mat = material(), geometry = new BufferGeometry()): Mesh {
  const mesh = new Mesh(geometry, mat)
  mesh.name = name
  mesh.userData = { name, footprint: [2, 1], height: 3.6 }
  return mesh
}

const pack = (...nodes: (Mesh | Group)[]): LoadedPack => ({ scene: new Group().add(...nodes), animations: [] })

/** Serves packs by file name; anything else is a 404. */
function loaderOf(packs: Record<string, LoadedPack | Promise<LoadedPack>>) {
  const loader = {
    loadAsync: vi.fn(async (url: string) => {
      const found = packs[url.split('/').pop()!.replace('.glb', '')]
      if (!found) throw new Error('404')
      return found
    }),
    dispose: vi.fn(),
  } satisfies PackLoader
  return { loader, createLoader: async () => loader }
}

let warn: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('AssetLibrary.load', () => {
  it('records a missing pack, warns once and keeps the others', async () => {
    const { loader, createLoader } = loaderOf({ kit: pack(node('floor_tile_a')) })
    const lib = await AssetLibrary.load('/assets/', ['kit', 'props'], { createLoader })
    expect(loader.loadAsync.mock.calls.map(([url]) => url)).toEqual(['/assets/kit.glb', '/assets/props.glb'])
    expect(lib.failed).toEqual(['props'])
    expect(lib.has('floor_tile_a')).toBe(true)
    expect(lib.has('counter_glass')).toBe(false)
    expect(lib.piece('counter_glass')).toBeNull()
    expect(lib.scene('counter_glass')).toBeNull()
    expect(lib.clips('counter_glass')).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain('props')
  })

  it('gives up on a pack that takes too long, and frees it if it still arrives', async () => {
    vi.useFakeTimers()
    const late = node('counter_glass')
    const freed = vi.fn()
    late.geometry.addEventListener('dispose', freed)
    let arrive!: (p: LoadedPack) => void
    const { loader, createLoader } = loaderOf({ props: new Promise((resolve) => (arrive = resolve)) })
    const loading = AssetLibrary.load('/assets/', ['props'], { createLoader, timeoutMs: 1000 })
    await vi.advanceTimersByTimeAsync(999)
    expect(warn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    const lib = await loading
    expect(lib.failed).toEqual(['props'])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(loader.dispose).not.toHaveBeenCalled()

    arrive(pack(late))
    await vi.advanceTimersByTimeAsync(0)
    expect(lib.piece('counter_glass')).toBeNull()
    expect(freed).toHaveBeenCalledTimes(1)
    expect(loader.dispose).toHaveBeenCalledTimes(1)
  })

  it('asks again only for what failed, once at a time, and says what came', async () => {
    const packs: Record<string, LoadedPack | Promise<LoadedPack>> = { kit: pack(node('floor_tile_a')) }
    const { loader, createLoader } = loaderOf(packs)
    const lib = await AssetLibrary.load('/assets/', ['kit', 'props'], { createLoader })
    expect(await lib.retry()).toEqual([])
    expect(lib.failed).toEqual(['props'])
    let arrive!: (p: LoadedPack) => void
    packs.props = new Promise((resolve) => (arrive = resolve))
    loader.loadAsync.mockClear()
    const again = lib.retry()
    expect(await lib.retry()).toEqual([])
    arrive(pack(node('counter_glass')))
    expect(await again).toEqual(['props'])
    expect(lib.failed).toEqual([])
    expect(lib.piece('counter_glass')).not.toBeNull()
    expect(await lib.retry()).toEqual([])
    expect(loader.loadAsync.mock.calls.map(([url]) => url)).toEqual(['/assets/props.glb'])
  })

  it('frees what a retry brings after the game has gone', async () => {
    const packs: Record<string, LoadedPack | Promise<LoadedPack>> = {}
    const { createLoader } = loaderOf(packs)
    const lib = await AssetLibrary.load('/assets/', ['props'], { createLoader })
    const late = node('counter_glass')
    const freed = vi.fn()
    late.geometry.addEventListener('dispose', freed)
    packs.props = pack(late)
    const again = lib.retry()
    lib.dispose()
    expect(await again).toEqual([])
    expect(freed).toHaveBeenCalledOnce()
    expect(lib.has('counter_glass')).toBe(false)
  })

  it('does not reject when the loader itself cannot be had', async () => {
    const createLoader = () => Promise.reject(new Error('chunk 404'))
    const lib = await AssetLibrary.load('/assets/', ['kit', 'props'], { createLoader })
    expect(lib.failed).toEqual(['kit', 'props'])
  })

  it('treats a pack it cannot make sense of as one that did not load', async () => {
    const empty = { animations: [] } as unknown as LoadedPack
    const { createLoader } = loaderOf({ props: empty, kit: pack(node('floor_tile_a')) })
    const lib = await AssetLibrary.load('/assets/', ['props', 'kit'], { createLoader })
    expect(lib.failed).toEqual(['props'])
    expect(lib.has('floor_tile_a')).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain('props')
    expect(() => lib.dispose()).not.toThrow()
  })

  it('leaves no timer behind', async () => {
    vi.useFakeTimers()
    await AssetLibrary.load('/assets/', ['kit', 'props'], loaderOf({ kit: pack() }))
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('AssetLibrary', () => {
  it('takes footprint and height from the glTF extras', async () => {
    const wall = node('wall_panel_a')
    const lib = await AssetLibrary.load('/assets/', ['kit'], loaderOf({ kit: pack(wall) }))
    expect(lib.piece('wall_panel_a')).toEqual({
      name: 'wall_panel_a', geometry: wall.geometry, material: wall.material, footprint: [2, 1], height: 3.6,
    })
  })

  it('lists variants sorted by name', async () => {
    const kit = pack(node('floor_tile_c'), node('wall_panel_a'), node('floor_tile_a'), node('floor_tile_b'))
    const lib = await AssetLibrary.load('/assets/', ['kit'], loaderOf({ kit }))
    expect(lib.variants('floor_tile_').map((p) => p.name)).toEqual(['floor_tile_a', 'floor_tile_b', 'floor_tile_c'])
    expect(lib.variants('ceiling_')).toEqual([])
  })

  it('hands out a rigged piece as a scene with its own clips, renamed', async () => {
    const rig = (name: string) => {
      const root = new Group()
      root.name = name
      root.userData = { name, footprint: [1, 1], height: 1.8 }
      return root.add(new Bone(), node(`${name}_body`))
    }
    const clip = (name: string) => new AnimationClip(name, 1, [new VectorKeyframeTrack('b.position', [0], [0, 0, 0])])
    const characters = pack(rig('player'), rig('entity'))
    characters.animations.push(clip('player:idle'), clip('entity:idle'), clip('player:walk'))
    const lib = await AssetLibrary.load('/assets/', ['characters'], loaderOf({ characters }))
    expect(lib.has('player')).toBe(true)
    expect(lib.piece('player')).toBeNull()
    expect(lib.scene('player')!.name).toBe('player')
    expect(lib.clips('player').map((c) => c.name)).toEqual(['idle', 'walk'])
    expect(lib.scene('player')!.animations).toEqual(lib.clips('player'))
    expect(lib.clips('entity')).toHaveLength(1)
  })

  it('disposes shared geometry, material and textures exactly once', async () => {
    const shared = material()
    const geometry = new BufferGeometry()
    const own = new BufferGeometry()
    const things = [shared, shared.map!, shared.roughnessMap!, geometry, own]
    const freed = things.map((thing) => {
      const cb = vi.fn()
      ;(thing as Texture).addEventListener('dispose', cb)
      return cb
    })
    const kit = pack(node('a', shared, geometry), node('b', shared, geometry), node('c', shared, own))
    const lib = await AssetLibrary.load('/assets/', ['kit'], loaderOf({ kit }))
    lib.dispose()
    lib.dispose()
    for (const cb of freed) expect(cb).toHaveBeenCalledTimes(1)
    expect(lib.has('a')).toBe(false)
  })
})

describe('loadAssets', () => {
  it('loads nothing with ?noassets=1', () => {
    expect(loadAssets('?offline=1&noassets=1')).toBeNull()
  })

  it('logs one line with what loaded and what did not', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const lib = await loadAssets('', loaderOf({}))
    expect(lib!.failed).toEqual(['kit', 'characters'])
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]![0]).toBe('assets: loaded none; failed kit, characters')
  })
})

describe('placePiece', () => {
  const near = (a: Vector3, b: Vector3) => expect(a.distanceTo(b)).toBeLessThan(1e-6)

  it('puts the origin where the placement says', () => {
    near(new Vector3().applyMatrix4(placePiece({ x: 3, z: 7, rotY: 1 })), toScene({ x: 3, z: 7 }, 0))
    near(new Vector3().applyMatrix4(placePiece({ x: 3, z: 7, y: 2, rotY: 1 })), toScene({ x: 3, z: 7 }, 2))
  })

  it('faces the front along the sim yaw `rotY`, without mirroring', () => {
    for (const rotY of [0, 0.4, Math.PI / 2, Math.PI, 4.5]) {
      const m = placePiece({ x: 0, z: 0, rotY })
      // A piece's front, +Y in Blender, is −Z in the glTF file.
      near(new Vector3(0, 0, -1).applyMatrix4(m), toScene({ x: Math.sin(rotY), z: Math.cos(rotY) }, 0))
      expect(m.determinant()).toBeCloseTo(1)
    }
  })

  it('needs no turn for a piece whose footprint runs along columns, then rows', () => {
    const m = placePiece({ x: 0, z: 0, rotY: 0 })
    expect(m.equals(new Matrix4())).toBe(true)
  })

  it('is what instances are placed with', async () => {
    const lib = await AssetLibrary.load('/assets/', ['kit'], loaderOf({ kit: pack(node('a')) }))
    const at = [{ x: 1, z: 2, rotY: 0 }, { x: 3, z: 4, rotY: 2 }]
    const mesh = instancePiece(lib.piece('a')!, at)
    const m = new Matrix4()
    expect(mesh.count).toBe(2)
    mesh.getMatrixAt(1, m)
    near(new Vector3(1, 1, 1).applyMatrix4(m), new Vector3(1, 1, 1).applyMatrix4(placePiece(at[1]!)))
  })
})

// The file in the repository, decompressed by the decoder the game ships. An L of conduit stands out from the front
// of `wall_panel_a`: a long upright, and a short foot that points to the right of whoever looks at it.
describe('the committed kit', () => {
  const load = () => AssetLibrary.load('/assets/', ['kit'], { createLoader: async () => ({ loadAsync: loadCommittedPack }) })

  it('has its pieces, with their size on the map', async () => {
    const lib = await load()
    expect(lib.failed).toEqual([])
    expect(lib.variants('floor_tile_')[0]!.footprint).toEqual([2, 2])
    const wall = lib.piece('wall_panel_a')!
    expect(wall.footprint).toEqual([2, 1])
    wall.geometry.computeBoundingBox()
    const { min, max } = wall.geometry.boundingBox!
    expect(max.x - min.x).toBeCloseTo(1, 2)
    expect(max.y - min.y).toBeCloseTo(3.6, 2)
    expect(wall.height).toBe(3.6)
  })

  it.each([0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2])('reads the right way round when turned to %f', async (rotY) => {
    const { geometry } = (await load()).piece('wall_panel_a')!
    const at = { x: 10, z: 20 }
    const m = placePiece({ ...at, rotY })
    const origin = toScene(at, 0)
    // Someone in front of the panel, looking at it. In the sim, their right is 90° on from the way they look.
    const front = toScene({ x: Math.sin(rotY), z: Math.cos(rotY) }, 0)
    const look = rotY + Math.PI
    const right = toScene({ x: Math.cos(look), z: -Math.sin(look) }, 0)
    const { position, uv, normal } = geometry.attributes
    const index = geometry.index!

    const conduit: { across: number; up: number }[] = []
    let sense = 0
    const p = [new Vector3(), new Vector3(), new Vector3()]
    for (let i = 0; i < position!.count; i++) {
      const v = p[0]!.fromBufferAttribute(position!, i).applyMatrix4(m).sub(origin)
      // Above the skirting, which stands out, too.
      if (v.dot(front) > 0.26 && v.y > 0.2) conduit.push({ across: v.dot(right), up: v.y })
    }
    expect(conduit.length).toBeGreaterThan(0)
    const top = Math.max(...conduit.map((c) => c.up))
    const foot = Math.min(...conduit.map((c) => c.up))
    const upright = conduit.filter((c) => c.up > top - 0.05).map((c) => c.across)
    const toe = conduit.filter((c) => c.up < foot + 0.05).map((c) => c.across)
    expect(top - foot).toBeGreaterThan(0.4)
    expect(Math.max(...toe)).toBeGreaterThan(Math.max(...upright) + 0.15)
    expect(Math.min(...toe)).toBeGreaterThan(Math.min(...upright) - 0.05)

    // The texture on the plain front: u grows to the viewer's right and v, which glTF counts from the top, downward.
    for (let t = 0; t < index.count; t += 3) {
      const ids = [0, 1, 2].map((k) => index.getX(t + k))
      const flat = ids.every((i) => new Vector3().fromBufferAttribute(normal!, i).transformDirection(m).dot(front) > 0.99)
      if (!flat) continue
      ids.forEach((i, k) => p[k]!.fromBufferAttribute(position!, i).applyMatrix4(m).sub(origin))
      if (p.some((v) => Math.abs(v.dot(front) - 0.25) > 0.002)) continue
      for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
        const across = p[b]!.dot(right) - p[a]!.dot(right)
        const up = p[b]!.y - p[a]!.y
        const du = uv!.getX(ids[b]!) - uv!.getX(ids[a]!)
        const dv = uv!.getY(ids[b]!) - uv!.getY(ids[a]!)
        if (Math.abs(across) > 0.1) expect(du * across).toBeGreaterThan(0)
        if (Math.abs(up) > 0.1) expect(dv * up).toBeLessThan(0)
        sense++
      }
    }
    expect(sense).toBeGreaterThan(0)
  })
})
