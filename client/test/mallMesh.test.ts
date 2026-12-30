import fixture from '@shared/map/fixture.json'
import maze from '@shared/map/maze-13.json'
import { InstancedMesh, Matrix4, Vector3 } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { mazes } from './mazes'
import { regionsOf } from '../src/render/regions'
import { buildFittings, buildRegion, planMall } from '../src/render/mallMesh'
import { MallMap } from '../src/sim/map'

const largest = MallMap.parse(maze)

/** How many rects cover each cell, keyed "c,r". */
function raster(rects: Float32Array, cell: number): Map<string, number> {
  const hits = new Map<string, number>()
  for (let i = 0; i < rects.length; i += 4) {
    const [x, z, sx, sz] = rects.subarray(i, i + 4) as unknown as [number, number, number, number]
    for (let r = z / cell; r < (z + sz) / cell; r++) {
      for (let c = x / cell; c < (x + sx) / cell; c++) hits.set(`${c},${r}`, (hits.get(`${c},${r}`) ?? 0) + 1)
    }
  }
  return hits
}

function cellsWhere(map: MallMap, test: (kind: string) => boolean): string[] {
  const out: string[] = []
  for (let r = 0; r < map.h; r++) {
    for (let c = 0; c < map.w; c++) if (test(map.kindAt(c, r))) out.push(`${c},${r}`)
  }
  return out
}

describe.each([['fixture', MallMap.parse(fixture)] as [string, MallMap], ...mazes])('planMall on %s', (_name, map) => {
  const plan = planMall(map)
  const exactly = (rects: Float32Array, cells: string[]) => {
    const hits = raster(rects, map.cell)
    expect([...hits.keys()].sort()).toEqual([...cells].sort())
    expect([...hits.values()].every((n) => n === 1)).toBe(true)
  }

  it('covers exactly the wall, exit and gate cells', () => {
    exactly(plan.walls, cellsWhere(map, (k) => k === '#'))
    exactly(plan.exitRects, cellsWhere(map, (k) => k === 'E'))
    exactly(plan.gateRects, cellsWhere(map, (k) => k === 'G'))
  })

  it('floors every cell that is not solid once, doorways too', () => {
    exactly(plan.floorRects, cellsWhere(map, (k) => k !== ' ' && k !== '#'))
  })
})

describe('the grey-box maze', () => {
  const map = largest
  const plan = planMall(map)
  const group = buildRegion(map).add(...buildFittings(map).children)
  const mesh = (name: string) => group.getObjectByName(name) as InstancedMesh
  const instance = (name: string, i: number) => {
    const m = new Matrix4()
    mesh(name).getMatrixAt(i, m)
    return { at: new Vector3().setFromMatrixPosition(m), size: new Vector3().setFromMatrixScale(m) }
  }

  it('needs fewer than 600 wall boxes for the largest maze', () => {
    expect(plan.walls.length / 4).toBeLessThan(600)
    expect(mesh('walls').count).toBe(plan.walls.length / 4)
  })

  it('places boxes through the sim-to-scene mapping', () => {
    const [x, z, sx, sz] = plan.walls as unknown as [number, number, number, number]
    const { at, size } = instance('walls', 0)
    expect(at.toArray()).toEqual([x + sx / 2, expect.closeTo(1.8, 5), -(z + sz / 2)])
    expect(size.x).toBeCloseTo(sx, 5)
    expect(size.y).toBeCloseTo(3.6, 5)
    expect(size.z).toBeCloseTo(sz, 5)
  })

  it('draws a ceiling over every bit of floor', () => {
    expect(mesh('floor').count).toBe(plan.floorRects.length / 4)
    expect(mesh('ceiling').count).toBe(plan.floorRects.length / 4)
    expect(instance('ceiling', 0).at.y - instance('ceiling', 0).size.y / 2).toBeCloseTo(3.6, 5)
  })

  it('includes a shutter for every gate and one for the exit, over a glowing strip', () => {
    expect(mesh('gate').count).toBe(plan.gateRects.length / 4)
    expect(mesh('exit door').count).toBe(plan.exitRects.length / 4)
    expect(mesh('exit').count).toBe(plan.exitRects.length / 4)
  })

  it('is the same maze when it is built a region at a time', () => {
    const cells = (name: string, groups: ReturnType<typeof buildRegion>[]) => {
      const out: string[] = []
      const m = new Matrix4()
      for (const one of groups) {
        const mesh = one.getObjectByName(name) as InstancedMesh
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, m)
          const [at, size] = [new Vector3().setFromMatrixPosition(m), new Vector3().setFromMatrixScale(m)]
          for (let x = at.x - size.x / 2; x < at.x + size.x / 2 - 0.1; x += 0.5) {
            for (let z = -at.z - size.z / 2; z < -at.z + size.z / 2 - 0.1; z += 0.5) out.push(`${x},${z}`)
          }
        }
      }
      return out.sort()
    }
    const regions = regionsOf(map).map((region) => buildRegion(map, region))
    for (const name of ['walls', 'floor', 'ceiling']) expect(cells(name, regions)).toEqual(cells(name, [group]))
  })
})
