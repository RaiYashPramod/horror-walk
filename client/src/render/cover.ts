// What hangs in the cells that one can hide in: strip curtains and tarpaulins that sway a little. People walk through
// it, so nothing here may look solid; without the kit it is thin slats.
import { float, positionLocal, sin, time, vec3 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import type { MallMap } from '../sim/map'
import { type AssetLibrary, instancePiece, type PiecePose } from './assets'
import { keep } from './dispose'
import { COVERS, planCover } from './dressingPlan'

/** Of `covers` in `tools/assets/kit.py`, in metres. */
const TOP = 2.12
const FOOT = 0.3
const OUT = 0.17
const SLATS = { count: 3, wide: 0.14 }
/** How far the foot of a curtain swings to either side. */
const SWING = 0.05

/** How much shorter than it was made a strip or a stretch of hem may be, so that no two are alike. */
const TORN = 0.28

/** Makes whatever is drawn with `material` swing from the rail. Instances are where they belong by the time this runs. */
function hung(material: THREE.MeshStandardNodeMaterial): THREE.MeshStandardNodeMaterial {
  const { x, y, z } = positionLocal
  const drop = float(TOP).sub(y).max(0)
  const loose = drop.div(TOP - FOOT).pow(1.5)
  // Along the wall, whichever way that runs; what differs from place to place follows from it.
  const along = x.add(z)
  const ragged = sin(along.mul(6.1)).mul(sin(along.mul(2.3).add(1))).mul(0.5).add(0.5)
  const bulge = sin(along.mul(3.1)).mul(0.05)
  const slow = sin(time.mul(0.9).add(along.mul(1.7))).mul(SWING)
  const quick = sin(time.mul(2.3).add(along.mul(5))).mul(SWING * 0.35)
  const sideways = slow.add(quick).add(bulge).mul(loose)
  material.positionNode = positionLocal.add(vec3(sideways, drop.mul(ragged).mul(TORN / (TOP - FOOT)), sideways))
  return keep(material)
}

const SLAT = (() => {
  // One geometry for all slats of a cell.
  const parts = Array.from({ length: SLATS.count }, (_, i) =>
    new THREE.BoxGeometry(SLATS.wide, TOP - FOOT, 0.012).translate((i - 1) * (0.5 / SLATS.count), (TOP + FOOT) / 2, -OUT).toNonIndexed())
  const slats = new THREE.BufferGeometry()
  for (const name of ['position', 'normal', 'uv']) {
    const all = parts.flatMap((part) => Array.from(part.attributes[name]!.array))
    slats.setAttribute(name, new THREE.BufferAttribute(new Float32Array(all), parts[0]!.attributes[name]!.itemSize))
  }
  return keep(slats)
})()
const GREY = hung(new THREE.MeshStandardNodeMaterial({ color: 0x3c4648, roughness: 1 }))

/** The kit's own material cannot move; a copy that can is made once and shows the same pictures. */
const copies = new WeakMap<THREE.Material, THREE.MeshStandardNodeMaterial>()
function swaying(material: THREE.Material): THREE.MeshStandardNodeMaterial {
  let copy = copies.get(material)
  if (!copy) {
    const { map, roughnessMap, metalnessMap, roughness, metalness } = material as THREE.MeshStandardMaterial
    // It writes its depth, though one can see through it, so that the haze stops at it and folds do not show through folds.
    copy = hung(new THREE.MeshStandardNodeMaterial({ map, roughnessMap, metalnessMap, roughness, metalness, transparent: true, depthWrite: true }))
    copies.set(material, copy)
  }
  return copy
}

/** One mesh for each kind. `lib` is null, or without the pieces, for the slats. */
export function buildCover(map: MallMap, seed: number, lib: Pick<AssetLibrary, 'piece'> | null): THREE.InstancedMesh[] {
  const plan = planCover(map, seed)
  if (!plan.length) return []
  const mesh = (piece: Parameters<typeof instancePiece>[0], poses: readonly PiecePose[]) => {
    const made = instancePiece(piece, poses)
    made.userData.passable = true
    made.computeBoundingSphere()
    return made
  }
  if (!lib || !COVERS.every((name) => lib.piece(name))) return [mesh({ name: 'cover', geometry: SLAT, material: GREY }, plan)]
  return COVERS.flatMap((name) => {
    const poses = plan.filter((p) => p.piece === name)
    if (!poses.length) return []
    const { geometry, material } = lib.piece(name)!
    const made = mesh({ name, geometry, material: swaying(material) }, poses)
    // Light goes through plastic; full shadows of the strips would stand on the wall behind them like bars.
    made.castShadow = name !== 'cover_strips'
    return [made]
  })
}
