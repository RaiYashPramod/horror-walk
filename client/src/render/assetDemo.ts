import * as THREE from 'three/webgpu'
import type { Vec2 } from '../sim/types'
import { type AssetLibrary, instancePiece, type PiecePose } from './assets'

/** `?assetdemo=1`: a row of kit pieces ahead of the spawn and to the right of the way to the gate, facing the spawn. */
export function buildAssetDemo(lib: AssetLibrary, spawn: Vec2): THREE.Group {
  const x = spawn.x + 3
  const row = [-4, -3, -2, -1].map((dz) => spawn.z + dz)
  // Yaw −π/2 faces −x, back toward the spawn. A little above the tarmac, which would otherwise flicker through.
  const walls = row.map((z): PiecePose => ({ x, z, rotY: -Math.PI / 2 }))
  const floors = row.map((z): PiecePose => ({ x: x - 0.75, z, y: 0.01, rotY: 0 }))
  const group = new THREE.Group()
  for (const [prefix, poses] of [['wall_panel_', walls], ['floor_tile_', floors]] as const) {
    const piece = lib.variants(prefix)[0]
    if (piece) group.add(instancePiece(piece, poses))
  }
  return group
}
