// Modelled art, made by `tools/assets/` and loaded beside the game: whatever is missing is drawn as before.
import * as THREE from 'three/webgpu'
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { toScene } from './coords'

/**
 * Something drawn with one geometry and one material, both shared by everything that shows it: do not dispose them.
 * Whatever belongs to a library has `userData.shared` set, and `disposeScene` leaves it alone.
 */
export interface Piece {
  name: string
  geometry: THREE.BufferGeometry
  material: THREE.Material
  /** Cells it covers along columns (its own x) and along rows (its own z) while `rotY` is 0. */
  footprint: [number, number]
  /** Metres. */
  height: number
}

/** Where a piece stands, in sim coordinates. */
export interface PiecePose {
  /** The centre of its footprint. */
  x: number
  z: number
  /** The sim yaw, in radians, that its front faces: 0 is +z, down the rows, and π/2 is +x, along the columns. */
  rotY: number
  /** Metres above the floor; 0 if left out. */
  y?: number
}

export type LoadedPack = Pick<Awaited<ReturnType<GLTFLoader['loadAsync']>>, 'animations'> & { scene: THREE.Object3D }

export interface PackLoader {
  loadAsync(url: string): Promise<LoadedPack>
  /** Called once no pack is under way any more. */
  dispose?(): void
}

interface LoadOptions {
  timeoutMs?: number
  /** Replaced in tests, which have neither a GPU nor workers. */
  createLoader?: () => Promise<PackLoader>
}

const BASE = '/assets/'
/** The pack that mazes are made of, and that of those who are in them. */
export const KIT = 'kit'
export const CHARACTERS = 'characters'
const PACKS = [KIT, CHARACTERS]
const TIMEOUT_MS = 15_000

async function createGltfLoader(): Promise<PackLoader> {
  // Fetched apart from the game, which starts without them.
  const [{ GLTFLoader }, { DRACOLoader }] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/loaders/DRACOLoader.js'),
  ])
  const draco = new DRACOLoader().setDecoderPath(`${BASE}draco/`)
  const gltf = new GLTFLoader().setDRACOLoader(draco)
  return { loadAsync: (url) => gltf.loadAsync(url), dispose: () => draco.dispose() }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer within ${ms / 1000} s`)), ms)
    work.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/** Floors and walls are mostly seen at a slant, where plain mipmaps would smear them. */
const ANISOTROPY = 8

function prepareShared(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    o.geometry.userData.shared = true
    for (const material of [o.material].flat() as THREE.Material[]) {
      material.userData.shared = true
      const { map, roughnessMap } = material as THREE.MeshStandardMaterial
      for (const texture of [map, roughnessMap]) if (texture) texture.anisotropy = ANISOTROPY
    }
  })
}

/** Frees everything that was loaded with a pack, each thing once however many pieces share it. */
function disposePack(pack: LoadedPack): void {
  const owned = new Set<{ dispose(): void }>()
  pack.scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    owned.add(o.geometry)
    for (const material of [o.material].flat() as THREE.Material[]) {
      owned.add(material)
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) owned.add(value)
    }
  })
  for (const thing of owned) thing.dispose()
}

/** The pieces of every pack that loaded, by the names they have in `tools/assets/`. */
export class AssetLibrary {
  readonly failed: string[] = []
  private readonly packs: LoadedPack[] = []
  private readonly nodes = new Map<string, THREE.Object3D>()
  private readonly pieces = new Map<string, Piece>()
  private busy = false
  private disposed = false

  private constructor(private readonly base: string, private readonly opts: LoadOptions) {}

  /** Never rejects: a pack that is missing, broken or late ends up in `failed`, with one warning. */
  static async load(base: string, packs: string[], opts: LoadOptions = {}): Promise<AssetLibrary> {
    const lib = new AssetLibrary(base, opts)
    await lib.fetch(packs)
    return lib
  }

  /** Asks once more for what failed, unless it is being asked for already. Resolves with the packs that came. */
  async retry(): Promise<string[]> {
    if (this.busy || this.disposed) return []
    const missing = [...this.failed]
    if (missing.length) await this.fetch(missing)
    return missing.filter((name) => !this.failed.includes(name))
  }

  private async fetch(packs: readonly string[]): Promise<void> {
    this.busy = true
    const { timeoutMs = TIMEOUT_MS, createLoader = createGltfLoader } = this.opts
    const loader = createLoader()
    const downloads = packs.map(async (name) => (await loader).loadAsync(`${this.base}${name}.glb`))
    const results = await Promise.allSettled(downloads.map((download) => withTimeout(download, timeoutMs)))
    results.forEach((result, i) => {
      const name = packs[i]!
      let reason: unknown
      try {
        if (result.status === 'fulfilled') {
          if (this.disposed) return disposePack(result.value)
          this.add(result.value)
          if (this.failed.includes(name)) this.failed.splice(this.failed.indexOf(name), 1)
          return
        }
        reason = result.reason
      } catch (e) {
        reason = e
      }
      if (!this.failed.includes(name)) this.failed.push(name)
      console.warn(`assets: pack "${name}" did not load, so plain shapes stand in for it`, reason)
      // It may yet arrive, and may be beyond freeing.
      downloads[i]!.then(disposePack).catch(() => {})
    })
    void Promise.allSettled(downloads).then(() => loader.then((l) => l.dispose?.(), () => {}))
    this.busy = false
  }

  private add(pack: LoadedPack): void {
    prepareShared(pack.scene)
    this.packs.push(pack)
    for (const node of pack.scene.children) {
      // three.js alters node names that its animations could not refer to, and keeps the original here.
      const { name, footprint, height } = node.userData as Partial<Piece>
      if (!name || !footprint || height === undefined) continue
      this.nodes.set(name, node)
      node.animations = pack.animations.filter((clip) => clip.name.startsWith(`${name}:`))
      for (const clip of node.animations) clip.name = clip.name.slice(name.length + 1)
      if (node instanceof THREE.Mesh) {
        this.pieces.set(name, { name, geometry: node.geometry, material: node.material, footprint, height })
      }
    }
  }

  /** Whether there is a piece of that name, rigged or not. */
  has(name: string): boolean {
    return this.nodes.has(name)
  }

  /** Null also for a rigged piece, which only `scene` can give. */
  piece(name: string): Piece | null {
    return this.pieces.get(name) ?? null
  }

  /** `floor_tile_` gives every kind of floor tile, sorted by name. */
  variants(prefix: string): Piece[] {
    const names = [...this.pieces.keys()].filter((name) => name.startsWith(prefix)).sort()
    return names.map((name) => this.pieces.get(name)!)
  }

  /** The one original, with its `animations`: clone it (`SkeletonUtils.clone` if it has bones) before showing it. */
  scene(name: string): THREE.Object3D | null {
    return this.nodes.get(name) ?? null
  }

  /** The clips made for that piece. The pack calls them `<piece>:<clip>`; here they go by `<clip>`. */
  clips(name: string): THREE.AnimationClip[] {
    return this.nodes.get(name)?.animations ?? []
  }

  dispose(): void {
    this.disposed = true
    this.packs.forEach(disposePack)
    this.packs.length = 0
    this.nodes.clear()
    this.pieces.clear()
  }
}

/** Starts loading the game's art, or returns null if the page's query string has `noassets=1`. */
export function loadAssets(query: string, opts?: LoadOptions): Promise<AssetLibrary> | null {
  if (new URLSearchParams(query).get('noassets') === '1') return null
  return AssetLibrary.load(BASE, PACKS, opts).then((lib) => {
    const loaded = PACKS.filter((name) => !lib.failed.includes(name))
    console.info(`assets: loaded ${loaded.join(', ') || 'none'}; failed ${lib.failed.join(', ') || 'none'}`)
    return lib
  })
}

const UP = new THREE.Vector3(0, 1, 0)
const ONE = new THREE.Vector3(1, 1, 1)

/**
 * The scene matrix of a piece: the only way from a sim pose to one.
 *
 * Blender's x, y and z are sim x, sim z and up. The exporter turns that into x, z, −y, which is where `toScene` puts
 * the same point, so a piece needs no mirroring. Its front, +y in Blender, faces sim yaw 0. Sim yaw turns the other
 * way round from three.js, as in `aimCamera`.
 */
export function placePiece(at: PiecePose, out = new THREE.Matrix4()): THREE.Matrix4 {
  return out.compose(toScene(at, at.y ?? 0), new THREE.Quaternion().setFromAxisAngle(UP, -at.rotY), ONE)
}

/** One draw call for every copy of a piece. */
export function instancePiece(piece: Pick<Piece, 'name' | 'geometry' | 'material'>, poses: readonly PiecePose[]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(piece.geometry, piece.material, poses.length)
  mesh.name = piece.name
  mesh.castShadow = true
  mesh.receiveShadow = true
  const m = new THREE.Matrix4()
  poses.forEach((pose, i) => mesh.setMatrixAt(i, placePiece(pose, m)))
  return mesh
}
