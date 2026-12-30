import * as THREE from 'three/webgpu'
import type { MallMap } from '../sim/map'
import { toScene } from './coords'
import { keep } from './dispose'
import type { Region } from './regions'

/** Rectangles are flat runs of (x, z, sx, sz): min corner and size, in sim metres. */
export interface MallGeometry {
  walls: Float32Array
  /** Everything but solid wall: all of it is indoors, so the ceiling is the same. Doorways are included. */
  floorRects: Float32Array
  exitRects: Float32Array
  gateRects: Float32Array
}

export const WALL_HEIGHT = 3.6

type Cells = Pick<Region, 'c0' | 'r0' | 'c1' | 'r1'>
const whole = (map: MallMap): Cells => ({ c0: 0, r0: 0, c1: map.w, r1: map.h })

/** Greedy merge: runs along each row, then equal runs on consecutive rows are stacked. */
function mergeCells(map: MallMap, wanted: (kind: string) => boolean, within: Cells = whole(map)): Float32Array {
  const boxes: { c: number; r: number; w: number; h: number }[] = []
  let open = new Map<string, (typeof boxes)[number]>()
  for (let r = within.r0; r < within.r1; r++) {
    const next: typeof open = new Map()
    for (let c = within.c0; c < within.c1; c++) {
      if (!wanted(map.kindAt(c, r))) continue
      const start = c
      while (c + 1 < within.c1 && wanted(map.kindAt(c + 1, r))) c++
      const key = `${start},${c - start + 1}`
      let box = open.get(key)
      if (box) box.h++
      else boxes.push((box = { c: start, r, w: c - start + 1, h: 1 }))
      next.set(key, box)
    }
    open = next
  }
  return Float32Array.from(boxes.flatMap((b) => [b.c * map.cell, b.r * map.cell, b.w * map.cell, b.h * map.cell]))
}

const isWall = (kind: string) => kind === '#'
const isFloor = (kind: string) => kind !== ' ' && kind !== '#'

export function planMall(map: MallMap): MallGeometry {
  return {
    walls: mergeCells(map, isWall),
    floorRects: mergeCells(map, isFloor),
    exitRects: mergeCells(map, (k) => k === 'E'),
    gateRects: mergeCells(map, (k) => k === 'G'),
  }
}

type Rect = [x: number, z: number, sx: number, sz: number]

function toRects(flat: Float32Array): Rect[] {
  return Array.from({ length: flat.length / 4 }, (_, i) => [...flat.subarray(i * 4, i * 4 + 4)] as Rect)
}

const CUBE = keep(new THREE.BoxGeometry(1, 1, 1))

/** One instanced mesh of boxes spanning `bottom`..`top` metres over each rectangle. */
function boxes(
  name: string,
  material: THREE.Material,
  rects: Rect[],
  bottom: number,
  top: number,
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(CUBE, material, rects.length)
  mesh.name = name
  mesh.castShadow = true
  mesh.receiveShadow = true
  const m = new THREE.Matrix4()
  rects.forEach(([x, z, sx, sz], i) => {
    const centre = toScene({ x: x + sx / 2, z: z + sz / 2 }, (bottom + top) / 2)
    mesh.setMatrixAt(i, m.makeScale(sx, top - bottom, sz).setPosition(centre))
  })
  return mesh
}

const matte = (color: number, emissive = 0x000000) =>
  keep(new THREE.MeshStandardNodeMaterial({ color, emissive, roughness: 1, metalness: 0 }))
const GREY = {
  walls: matte(0x6a6e70), floor: matte(0x3a3d3f), ceiling: matte(0x222426),
  exit: matte(0x101010, 0x2f8f5a), gate: matte(0x55595c), 'exit door': matte(0x4a5550),
}

/** The grey-box maze within one region: `walls`, `floor` and `ceiling`. */
export function buildRegion(map: MallMap, region: Cells = whole(map)): THREE.Group {
  const floor = toRects(mergeCells(map, isFloor, region))
  return new THREE.Group().add(
    boxes('walls', GREY.walls, toRects(mergeCells(map, isWall, region)), 0, WALL_HEIGHT),
    boxes('floor', GREY.floor, floor, -0.1, 0),
    boxes('ceiling', GREY.ceiling, floor, WALL_HEIGHT, WALL_HEIGHT + 0.1),
  )
}

/** What shuts the maze: `gate`, `exit door`, and `exit`, a strip on the ground that says which way is out. */
export function buildFittings(map: MallMap): THREE.Group {
  const plan = planMall(map)
  return new THREE.Group().add(
    boxes('exit', GREY.exit, toRects(plan.exitRects), 0, 0.02),
    boxes('gate', GREY.gate, toRects(plan.gateRects), 0, WALL_HEIGHT),
    boxes('exit door', GREY['exit door'], toRects(plan.exitRects), 0, WALL_HEIGHT),
  )
}
