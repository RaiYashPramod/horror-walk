// Many pieces that never move, as one geometry: one draw call, however many kinds of piece there are.
import * as THREE from 'three/webgpu'
import type { AssetLibrary, Piece } from './assets'
import { placePiece } from './assets'
import type { Placement } from './dressingPlan'

export interface Batch {
  material: THREE.Material
  castShadow: boolean
  placements: Placement[]
}

/** What can share a mesh: the same material and, if `casts` is given, either all of it casts shadows or none of it does. */
export function batches(lib: Pick<AssetLibrary, 'piece'>, plan: readonly Placement[], casts: ((piece: string) => boolean) | null): Batch[] {
  const out: Batch[] = []
  for (const p of plan) {
    const { material } = lib.piece(p.piece)!
    const castShadow = casts?.(p.piece) ?? false
    let batch = out.find((b) => b.material === material && b.castShadow === castShadow)
    if (!batch) out.push((batch = { material, castShadow, placements: [] }))
    batch.placements.push(p)
  }
  return out
}

const PARTS = [['position', 3], ['normal', 3], ['uv', 2]] as const

/** The pieces of a batch where they stand, in the scene's space. */
export function mergeBatch(lib: Pick<AssetLibrary, 'piece'>, { material, castShadow, placements }: Batch): THREE.Mesh {
  const pieces = placements.map((p): Piece => lib.piece(p.piece)!)
  let corners = 0
  let ends = 0
  for (const { geometry } of pieces) {
    corners += geometry.attributes.position!.count
    ends += geometry.index!.count
  }
  const [position, normal, uv] = PARTS.map(([, size]) => new Float32Array(corners * size)) as [Float32Array, Float32Array, Float32Array]
  const index = corners > 0xffff ? new Uint32Array(ends) : new Uint16Array(ends)
  const m = new THREE.Matrix4()
  let at = 0
  let end = 0
  placements.forEach((p, n) => {
    const { geometry } = pieces[n]!
    const { array: from } = geometry.attributes.position!
    const { array: ways } = geometry.attributes.normal!
    const { count } = geometry.attributes.position!
    // Only ever turned about the vertical and moved.
    const e = placePiece(p, m).elements
    const [xx, xz, zx, zz] = [e[0]!, e[2]!, e[8]!, e[10]!]
    for (let i = 0, o = at * 3; i < count * 3; i += 3, o += 3) {
      const [x, z, nx, nz] = [from[i]!, from[i + 2]!, ways[i]!, ways[i + 2]!]
      position[o] = xx * x + zx * z + e[12]!
      position[o + 1] = from[i + 1]! + e[13]!
      position[o + 2] = xz * x + zz * z + e[14]!
      normal[o] = xx * nx + zx * nz
      normal[o + 1] = ways[i + 1]!
      normal[o + 2] = xz * nx + zz * nz
    }
    uv.set(geometry.attributes.uv!.array as Float32Array, at * 2)
    const { array: order } = geometry.index!
    for (let i = 0; i < order.length; i++) index[end++] = order[i]! + at
    at += count
  })
  const geometry = new THREE.BufferGeometry()
  ;[position, normal, uv].forEach((array, i) => geometry.setAttribute(PARTS[i]![0], new THREE.BufferAttribute(array, PARTS[i]![1])))
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  geometry.computeBoundingSphere()
  const mesh = new THREE.Mesh(geometry, material)
  mesh.castShadow = castShadow
  mesh.receiveShadow = true
  return mesh
}
