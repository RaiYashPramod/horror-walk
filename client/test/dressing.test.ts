import fixture from '@shared/map/fixture.json'
import maze13 from '@shared/map/maze-13.json'
import { InstancedMesh, Matrix4, Mesh, type Object3D, Scene, Vector3 } from 'three/webgpu'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { disposeTree } from '../src/render/dispose'
import { AssetLibrary, placePiece } from '../src/render/assets'
import { MallShell } from '../src/render/dressing'
import { FINISHES, type Placement, planBreakers, planCover, planDoors, planExit, planFinishes, planFixtures, planShell } from '../src/render/dressingPlan'
import { planLights, works } from '../src/render/lightPlan'
import { MallLights } from '../src/render/lights'
import { batches, mergeBatch } from '../src/render/merge'
import { regionOf, regionsOf } from '../src/render/regions'
import { TIERS } from '../src/render/tiers'
import { MallMap } from '../src/sim/map'
import manifest from '../../tools/assets/manifest.json'
import { loadCommittedPack } from './glb'
import { mazes } from './mazes'

const SEED = 312
const byHand = MallMap.parse(fixture)
const largest = MallMap.parse(maze13)
const pieces = manifest as unknown as Record<string, { footprint: [number, number]; gap?: number; passable?: boolean }>
const all = { has: (name: string) => name in pieces }
const without = (...names: string[]) => ({ has: (name: string) => all.has(name) && !names.includes(name) })

const FACINGS = [[0, 1], [1, 0], [0, -1], [-1, 0]] as const
/** The step to the cell in front of something that faces `rotY`: columns, rows. */
const ahead = (rotY: number) => FACINGS[Math.round(rotY / (Math.PI / 2)) % 4]!

/** The cells under a placement, "c,r". Fails if its footprint does not lie on whole cells. */
function under(map: MallMap, p: Placement): string[] {
  const [across, deep] = pieces[p.piece]!.footprint
  const [w, d] = ahead(p.rotY)[0] === 0 ? [across, deep] : [deep, across]
  const [c0, r0] = [p.x / map.cell - w / 2, p.z / map.cell - d / 2]
  expect([c0, r0].every(Number.isInteger), `${p.piece} at ${p.x},${p.z} is off the grid`).toBe(true)
  return Array.from({ length: w * d }, (_, i) => `${c0 + (i % w)},${r0 + Math.floor(i / w)}`)
}

const cellsWhere = (map: MallMap, test: (c: number, r: number) => boolean) => {
  const out: string[] = []
  for (let r = 0; r < map.h; r++) for (let c = 0; c < map.w; c++) if (test(c, r)) out.push(`${c},${r}`)
  return out
}
const walkable = (map: MallMap, c: number, r: number) => !map.blocked(c, r, { gate: true, exit: true })
const isPanel = (p: Placement) => /^wall_(panel|outer)/.test(p.piece)
const nearTo = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z))

it('has twenty mazes of all sizes to try things on', () => {
  expect(mazes.length).toBeGreaterThanOrEqual(20)
  expect(new Set(mazes.map(([, map]) => map.w)).size).toBe(3)
})

describe.each([['fixture', byHand] as [string, MallMap], ...mazes])('planShell on %s', (_name, map) => {
  const plan = [...planShell(map, all, SEED), ...planExit(map, all)]
  const of = (test: RegExp) => plan.filter((p) => test.test(p.piece))
  const once = (placed: Placement[], cells: string[]) =>
    expect(placed.flatMap((p) => under(map, p)).sort()).toEqual([...cells].sort())

  it('gives the same plan for the same seed, and another for another', () => {
    const shell = planShell(map, all, SEED)
    expect(planShell(map, all, SEED)).toEqual(shell)
    expect(planShell(map, all, SEED + 1)).not.toEqual(shell)
  })

  it('has exactly one panel on every wall face that borders a walkable cell, and none facing a solid one', () => {
    const wanted = cellsWhere(map, (c, r) => map.kindAt(c, r) === '#').flatMap((key) => {
      const [c, r] = key.split(',').map(Number) as [number, number]
      return FACINGS.filter(([dc, dr]) => walkable(map, c + dc, r + dr)).map(([dc, dr]) => `${key}>${dc},${dr}`)
    })
    const placed = plan.filter(isPanel).flatMap((p) => under(map, p).map((key) => `${key}>${ahead(p.rotY)}`))
    // A pillar brings all of its own faces.
    const pillars = of(/^pillar$/).flatMap((p) => under(map, p)).flatMap((key) => wanted.filter((f) => f.startsWith(`${key}>`)))
    expect([...placed, ...pillars].sort()).toEqual(wanted.sort())
  })

  it('stands on exactly the wall cells that can be seen', () => {
    const seen = cellsWhere(map, (c, r) => map.kindAt(c, r) === '#' && FACINGS.some(([dc, dr]) => walkable(map, c + dc, r + dr)))
    const placed = plan.filter((p) => isPanel(p) || p.piece === 'pillar').flatMap((p) => under(map, p))
    const hidden = of(/^pillar$/).flatMap((p) => under(map, p)).filter((key) => map.kindAt(...(key.split(',').map(Number) as [number, number])) !== '#')
    expect([...new Set(placed)].sort()).toEqual(seen.sort())
    expect(hidden).toEqual([])
  })

  it('ends a row of panels with the half one on the right, where its picture carries on', () => {
    const faces = new Set(plan.filter(isPanel).flatMap((p) => under(map, p).map((key) => `${key}>${ahead(p.rotY)}`)))
    for (const p of of(/^wall_panel_half/)) {
      const [c, r] = under(map, p)[0]!.split(',').map(Number) as [number, number]
      const [dc, dr] = ahead(p.rotY)
      // Seen from in front, right is a quarter turn on from the way one looks.
      const next = `${c - dr},${r + dc}`
      expect(faces.has(`${next}>${dc},${dr}`), `${p.piece} at ${c},${r}`).toBe(false)
    }
  })

  it('never makes a solid wall look open: no gap under anything on it that one could crawl through', () => {
    const onWalls = plan.filter((p) => under(map, p).every((key) => map.kindAt(...(key.split(',').map(Number) as [number, number])) === '#'))
    for (const p of onWalls) expect(pieces[p.piece]!.gap ?? 0, p.piece).toBeLessThanOrEqual(0.35)
  })

  it('has nothing standing out from the panels behind shutters, the exit door and its sign', () => {
    const face = (p: Placement) => under(map, p).map((key) => `${key}>${ahead(p.rotY)}`)
    const covered = new Set(of(/^(shutter_|exit_)/).flatMap(face))
    for (const p of of(/^wall_panel_a$/)) expect(face(p).some((f) => covered.has(f)), `${p.x},${p.z}`).toBe(false)
  })

  it('puts guards only on corners that stick out', () => {
    for (const p of of(/^wall_corner$/)) {
      const [c, r] = under(map, p)[0]!.split(',').map(Number) as [number, number]
      const [dc, dr] = ahead(p.rotY)
      expect(map.kindAt(c, r)).toBe('#')
      for (const [i, j] of [[dc, dr], [dr, -dc], [dc + dr, dr - dc]] as const) expect(walkable(map, c + i, r + j)).toBe(true)
    }
  })

  it('floors and ceils every walkable cell once, doorways too', () => {
    const cells = cellsWhere(map, (c, r) => walkable(map, c, r))
    for (const part of [/^floor_/, /^ceiling_/]) once(of(part), cells)
  })

  it('leaves no board out at a light fixture', () => {
    const gone = new Set(of(/missing|hanging/).flatMap((p) => under(map, p)))
    for (const at of map.lights) {
      const { c, r } = map.cellOf(at)
      for (const dc of [-1, 0, 1]) expect(gone.has(`${c + dc},${r}`)).toBe(false)
    }
  })

  it('hangs a fixture over every light cell, dead where lightPlan.ts says so', () => {
    const planned = planFixtures(map, all, SEED).map((p) => ({ at: { x: p.x, z: p.z }, works: p.piece === 'tube_fixture' }))
    expect(planned).toEqual(planLights(map, SEED).map((f) => ({ at: f.at, works: works(f) })))
  })

  it('has a breaker box for every breaker cell, on a solid wall beside it that it faces away from, and no other', () => {
    const boxes = planBreakers(map)
    expect(boxes).toHaveLength(map.breakers.length)
    boxes.forEach((box, id) => {
      const { c, r } = map.cellOf(map.breakers[id]!)
      const [cell] = under(map, { piece: 'breaker_box', ...box! })
      const [dc, dr] = ahead(box!.rotY)
      expect(cell).toBe(`${c - dc},${r - dr}`)
      expect(map.kindAt(c - dc, r - dr)).toBe('#')
      // It looks into its room: nothing solid for three metres.
      if (map !== byHand) for (let i = 0; i < 6; i++) expect(walkable(map, c + dc * i, r + dr * i)).toBe(true)
      const behind = new Set(plan.filter((p) => p.piece === 'wall_panel_a' || p.piece.startsWith('shutter_')).flatMap((p) => under(map, p).map((key) => `${key}>${ahead(p.rotY)}`)))
      for (const i of [-1, 0, 1]) expect(behind.has(`${c - dc - dr * i},${r - dr + dc * i}>${dc},${dr}`)).toBe(false)
    })
    expect(of(/^breaker/)).toEqual([])
  })

  it('puts a shutter over every gate and the exit, each facing a side that can be walked on', () => {
    for (const kind of ['G', 'E'] as const) {
      const doors = planDoors(map, all, kind)
      const cells = cellsWhere(map, (c, r) => map.kindAt(c, r) === kind)
      if (cells.length % 4 || map === byHand && kind === 'E') expect(doors).toEqual([])
      else once(doors, cells)
      for (const p of doors) for (const key of under(map, p)) {
        const [c, r] = key.split(',').map(Number) as [number, number]
        expect(walkable(map, c + ahead(p.rotY)[0], r + ahead(p.rotY)[1])).toBe(true)
      }
      expect(planDoors(map, without('gate_shutter'), kind)).toEqual([])
    }
    expect(of(/^gate_shutter$/)).toEqual([])
  })

  it('hangs cover in every cell that one can hide in, with a wall at its back and the same kind along a stretch', () => {
    const cover = planCover(map, SEED)
    once(cover, cellsWhere(map, (c, r) => map.isCover(c, r)))
    const kind = new Map(cover.map((p) => [under(map, p)[0]!, p]))
    if (map !== byHand) for (const p of cover) {
      const [c, r] = under(map, p)[0]!.split(',').map(Number) as [number, number]
      const [dc, dr] = ahead(p.rotY)
      expect(map.kindAt(c - dc, r - dr)).toBe('#')
      const next = kind.get(`${c - dr},${r + dc}`)
      if (next) expect([next.piece, next.rotY]).toEqual([p.piece, p.rotY])
    }
  })

  it('panels the wall behind the exit like any other when there is no way out to hang on it', () => {
    const face = (p: Placement) => under(map, p).map((key) => `${key}>${ahead(p.rotY)}`)
    const bare = planShell(map, without('exit_door'), SEED).filter(isPanel).flatMap(face)
    expect(bare.sort()).toEqual(plan.filter(isPanel).flatMap(face).sort())
    expect(planExit(map, without('exit_door')).map((p) => p.piece)).toEqual(['exit_sign'])
  })

  it('hangs one exit sign before the exit, facing the maze', () => {
    const [sign, ...more] = of(/^exit_sign$/)
    expect(more).toEqual([])
    const [dc, dr] = ahead(sign!.rotY)
    for (const key of under(map, sign!)) {
      const [c, r] = key.split(',').map(Number) as [number, number]
      expect(map.isExit(c, r)).toBe(true)
      expect(walkable(map, c + dc, r + dr)).toBe(true)
    }
  })

  it('plans nothing when there are no pieces', () => {
    expect(planShell(map, { has: () => false }, SEED)).toEqual([])
  })
})

describe('planShell on the largest maze', () => {
  const map = largest
  const plan = planShell(map, all, SEED)
  const of = (test: RegExp) => plan.filter((p) => test.test(p.piece))

  it('has holes in the ceiling everywhere, but far more in the wet and bare parts', () => {
    const finishes = planFinishes(map, SEED)
    const share = (names: string[]) => {
      const tiles = of(/^ceiling_/).filter((p) => names.includes(finishes[regionOf(map, map.cellOf(p).c, map.cellOf(p).r)]!) && !map.roomAt(p))
      return tiles.filter((p) => /missing|hanging/.test(p.piece)).length / tiles.length
    }
    expect(share(['wet', 'bare'])).toBeGreaterThan(0.2)
    expect(share(['clean', 'cracked', 'service'])).toBeLessThan(0.12)
  })

  it('stains walls mostly near the holes in the ceiling', () => {
    const holes = of(/missing|hanging/)
    const finishes = planFinishes(map, SEED)
    const walls = of(/^wall_panel_[abc]$/).filter((p) => finishes[regionOf(map, map.cellOf(p).c, map.cellOf(p).r)] === 'clean')
    const share = (list: Placement[]) => list.filter((p) => p.piece === 'wall_panel_c').length / list.length
    const near = (p: Placement) => holes.some((hole) => nearTo(p, hole) < 1.3)
    expect(share(walls.filter(near))).toBeGreaterThan(3 * share(walls.filter((p) => !near(p))))
  })

  it('frames the doors and nothing else', () => {
    const framed = of(/^shopfront_frame/).flatMap((p) => under(map, p)).sort()
    expect(framed).toEqual(cellsWhere(map, (c, r) => 'GE'.includes(map.kindAt(c, r))).sort())
  })

  it('puts shutters only on walls', () => {
    const shut = of(/^shutter_/)
    for (const p of shut) {
      const [dc, dr] = ahead(p.rotY)
      for (const key of under(map, p)) {
        const [c, r] = key.split(',').map(Number) as [number, number]
        expect(map.kindAt(c, r)).toBe('#')
        expect(walkable(map, c + dc, r + dr)).toBe(true)
      }
    }
  })
})

describe('the finish of the regions', () => {
  const piecesOf = (map: MallMap, seed: number) => {
    const out = new Map<number, Map<string, number>>()
    for (const p of planShell(map, all, seed)) {
      const { c, r } = map.cellOf(p)
      if (!/^(floor|wall_panel|wall_outer)/.test(p.piece) || map.rooms.some((o) => c >= o.c - 2 && c <= o.c + o.w + 2 && r >= o.r - 2 && r <= o.r + o.h + 2)) continue
      const counts = out.get(regionOf(map, c, r)) ?? new Map<string, number>()
      out.set(regionOf(map, c, r), counts.set(p.piece, (counts.get(p.piece) ?? 0) + 1))
    }
    return out
  }

  it.each(mazes)('is the same for the same seed on %s, and never that of the region beside it', (_name, map) => {
    const finishes = planFinishes(map, map.seed)
    expect(planFinishes(map, map.seed)).toEqual(finishes)
    const across = Math.max(...regionsOf(map).map((r) => (r.r0 === 0 ? r.id : 0))) + 1
    finishes.forEach((name, id) => {
      if (id % across) expect(name).not.toBe(finishes[id - 1])
      expect(name).not.toBe(finishes[id - across])
    })
    expect(new Set(finishes).size).toBeGreaterThanOrEqual(3)
  })

  it('changes with the seed', () => {
    expect(new Set([1, 2, 3, 4].map((seed) => planFinishes(largest, seed).join())).size).toBe(4)
  })

  it('shows: floors and walls of a region are those of its finish', () => {
    const finishes = planFinishes(largest, SEED)
    for (const [id, counts] of piecesOf(largest, SEED)) {
      const { walls, floor } = FINISHES[finishes[id]!]!
      // The doorway of the exit is a single row of cells.
      const allowed = [walls.sound, walls.worn, walls.odd, floor.sound, floor.worn, 'floor_tile_half_a', 'wall_panel_half_a']
      for (const piece of counts.keys()) expect(allowed, finishes[id]).toContain(piece)
    }
  })

  it('gives every room the tiles', () => {
    for (const p of planShell(largest, all, SEED)) {
      if (p.piece.startsWith('floor') && largest.roomAt(p)) expect(p.piece).toBe('floor_tile_d')
      // And no corridor, or it would not say that this is a room.
      if (p.piece === 'floor_tile_d') expect(largest.rooms.some((o) => p.x > o.c / 2 - 1.1 && p.x < (o.c + o.w) / 2 + 1.1 && p.z > o.r / 2 - 1.1 && p.z < (o.r + o.h) / 2 + 1.1)).toBe(true)
    }
  })
})

describe.each([['fixture', byHand] as [string, MallMap], ...mazes])('regionsOf %s', (_name, map) => {
  it('covers every cell once, nearest first, and agrees with regionOf', () => {
    const from = map.spawns[0]!
    const regions = regionsOf(map, from)
    const hits = new Uint8Array(map.w * map.h)
    for (const { id, c0, r0, c1, r1 } of regions) {
      for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) {
        hits[r * map.w + c]!++
        expect(regionOf(map, c, r)).toBe(id)
      }
    }
    expect(hits.every((n) => n === 1)).toBe(true)
    const { c, r } = map.cellOf(from)
    expect(regions[0]!.id).toBe(regionOf(map, c, r))
  })
})

const names = (root: Object3D) => root.children.map((o) => o.name).sort()

describe('MallShell', () => {
  const map = largest
  let lib: AssetLibrary
  beforeAll(async () => {
    lib = await AssetLibrary.load('/assets/', ['kit'], { createLoader: async () => ({ loadAsync: loadCommittedPack }) })
  })
  /** The kit without some of its pieces. */
  const lacking = (...gone: string[]) =>
    ({ has: without(...gone).has, piece: (n: string) => (gone.includes(n) ? null : lib.piece(n)) }) as AssetLibrary
  const setUp = (of = map) => {
    const scene = new Scene()
    const lights = new MallLights(scene, TIERS.high)
    lights.setMap(of, SEED)
    return { scene, lights, view: { lights, shadows: true, post: { compile: async (_: Object3D) => {} } }, shell: new MallShell(scene, of, SEED) }
  }
  const dressed = async (from: AssetLibrary, of = map) => {
    const made = setUp(of)
    await made.shell.dress(from, made.view)
    return made
  }
  const meshes = (root: Object3D) => {
    const out: Mesh[] = []
    root.traverse((o) => o instanceof Mesh && out.push(o))
    return out
  }
  const regions = (scene: Scene) => scene.children.filter((o) => o.name.startsWith('region '))
  const triangles = (mesh: Mesh) => ((mesh.geometry.index ?? mesh.geometry.attributes.position!).count / 3) * (mesh instanceof InstancedMesh ? mesh.count : 1)
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0)

  it.each(mazes)('draws the regions of %s with a few merged meshes, and every piece of the plan is in one', async (_name, of) => {
    for (const shadows of [true, false]) {
      const { scene, view, shell } = setUp(of)
      view.shadows = shadows
      await shell.dress(lib, view)
      const shells = regions(scene).flatMap(meshes)
      expect(shells.some((m) => m instanceof InstancedMesh)).toBe(false)
      expect(shells.length).toBeLessThanOrEqual(regionsOf(of).length * (shadows ? 4 : 2))
      expect(meshes(scene).length).toBeLessThanOrEqual(shadows ? 84 : 52)
      const merged = planShell(of, lib, SEED)
      expect(sum(shells.map(triangles))).toBe(sum(merged.map((p) => lib.piece(p.piece)!.geometry.index!.count / 3)))
      const alone = planExit(of, lib).map((p) => p.piece)
      expect(alone).toEqual(['exit_sign', 'exit_door'])
      for (const piece of alone) expect((scene.getObjectByName(piece) as InstancedMesh).count).toBe(1)
    }
  })

  it('keeps every corner of a merged piece where the piece alone would have it, facing the same way', () => {
    const plan = planShell(map, lib, SEED).filter((_, i) => i % 40 === 0)
    for (const batch of batches(lib, plan, null)) {
      const { position, normal, uv } = mergeBatch(lib, batch).geometry.attributes
      let at = 0
      const [v, w, m] = [new Vector3(), new Vector3(), new Matrix4()]
      for (const p of batch.placements) {
        const own = lib.piece(p.piece)!.geometry.attributes
        placePiece(p, m)
        for (let i = 0; i < own.position!.count; i++, at++) {
          v.fromBufferAttribute(own.position!, i).applyMatrix4(m)
          expect(v.distanceTo(w.fromBufferAttribute(position!, at))).toBeLessThan(1e-4)
          v.fromBufferAttribute(own.normal!, i).transformDirection(m)
          expect(v.distanceTo(w.fromBufferAttribute(normal!, at))).toBeLessThan(0.02)
          expect([uv!.getX(at), uv!.getY(at)]).toEqual([own.uv!.getX(i), own.uv!.getY(i)])
        }
      }
      expect(at).toBe(position!.count)
    }
  })

  it('draws each region in a sphere of its own, small enough to be left out when it is not in view', async () => {
    const { scene } = await dressed(lib)
    expect(regions(scene)).toHaveLength(regionsOf(map).length)
    for (const { id, c0, r0, c1, r1 } of regionsOf(map)) {
      const own = meshes(scene.getObjectByName(`region ${id}`)!)
      expect(own.length).toBeGreaterThan(0)
      for (const mesh of own) {
        expect(mesh.frustumCulled).toBe(true)
        expect(mesh.geometry.boundingSphere!.radius).toBeLessThan(12)
        mesh.geometry.computeBoundingBox()
        const { min, max } = mesh.geometry.boundingBox!
        // Faces lie on the edges of cells, and a little sticks out.
        expect(min.x).toBeGreaterThan(c0 / 2 - 0.3)
        expect(max.x).toBeLessThan(c1 / 2 + 0.3)
        expect(-max.z).toBeGreaterThan(r0 / 2 - 0.3)
        expect(-min.z).toBeLessThan(r1 / 2 + 0.3)
      }
    }
  })

  it('casts shadows from walls and frames, not from floors and ceilings, and splits nothing where nothing casts', async () => {
    const plan = planShell(map, lib, SEED)
    const split = batches(lib, plan, (piece) => /^wall_/.test(piece))
    expect(new Set(split.map((b) => b.castShadow)).size).toBe(2)
    for (const b of split) for (const p of b.placements) expect(/^wall_/.test(p.piece)).toBe(b.castShadow)
    expect(batches(lib, plan, null).length).toBeLessThan(split.length)
    const { scene } = await dressed(lib)
    const flat = regions(scene).flatMap(meshes).filter((m) => !m.castShadow)
    expect(flat.length).toBeGreaterThan(0)
    expect(regions(scene).flatMap(meshes).every((m) => m.receiveShadow)).toBe(true)
  })

  describe.each(['kit', 'grey'])('what is solid in the %s maze', (kind) => {
    const empty = { has: () => false, piece: () => null } as unknown as AssetLibrary

    /** Calls back with every corner of everything drawn but the doors, in cells. */
    const corners = (scene: Scene, of: MallMap, seen: (mesh: Mesh, c: number, r: number, y: number) => void) => {
      const v = new Vector3()
      const m = new Matrix4()
      for (const mesh of meshes(scene)) {
        if (/door|gate/.test(`${mesh.name} ${mesh.parent!.name}`)) continue
        const { position } = mesh.geometry.attributes
        for (let i = 0; i < (mesh instanceof InstancedMesh ? mesh.count : 1); i++) {
          if (mesh instanceof InstancedMesh) mesh.getMatrixAt(i, m)
          for (let k = 0; k < position!.count; k++) {
            v.fromBufferAttribute(position!, k)
            if (mesh instanceof InstancedMesh) v.applyMatrix4(m)
            seen(mesh, v.x / of.cell, -v.z / of.cell, v.y)
          }
        }
      }
    }

    it.each(mazes)('is never on a cell that can be walked on in %s, and what can be walked through is only there', async (_name, of) => {
      const { scene } = await dressed(kind === 'kit' ? lib : empty, of)
      const wrong: string[] = []
      let passable = 0
      corners(scene, of, (mesh, c, r, y) => {
        if (mesh.userData.passable) {
          passable++
          const near = [-0.05, 0.05].some((dc) => [-0.05, 0.05].some((dr) => of.isCover(Math.floor(c + dc), Math.floor(r + dr))))
          if (!near || y < 0.25) wrong.push(`${mesh.name} at ${c},${r},${y}`)
          return
        }
        // From the skirting to above the head. Up to 0.24 m out of a wall is something that hangs on it.
        if (y < 0.15 || y > 2.05) return
        const deep = 0.48
        const free = [-deep, 0, deep].every((dc) => [-deep, 0, deep].every((dr) => walkable(of, Math.floor(c + dc), Math.floor(r + dr))))
        if (free) wrong.push(`${mesh.name || mesh.parent!.name} at ${c},${r},${y}`)
      })
      expect(wrong.slice(0, 3)).toEqual([])
      expect(passable).toBeGreaterThan(0)
      const covers = meshes(scene).filter((m) => m.userData.passable) as InstancedMesh[]
      expect(sum(covers.map((m) => m.count))).toBe(cellsWhere(of, (c, r) => of.isCover(c, r)).length)
    })
  })

  it('calls only the hanging cover passable, and hangs it well off the floor', () => {
    for (const [name, piece] of Object.entries(pieces)) expect(!!piece.passable, name).toBe(name.startsWith('cover_'))
    for (const name of ['cover_strips', 'cover_sheet']) expect(pieces[name]!.gap).toBeGreaterThanOrEqual(0.25)
  })

  it.each([['breaker_box', -1], ['breaker_box_on', 1]] as const)('has a %s flat on the wall, up to the ceiling, with its lever on the right side of level', (name, way) => {
    expect(pieces[name]!.gap).toBe(0)
    const { attributes: { position } } = lib.piece(name)!.geometry
    const points = Array.from({ length: position!.count }, (_, i) => new Vector3().fromBufferAttribute(position!, i))
    expect(Math.max(...points.map((p) => p.z))).toBeCloseTo(-0.25, 2)
    expect(Math.max(...points.map((p) => p.y))).toBeCloseTo(3.6, 2)
    // Nothing but the lever stands out as far.
    const lever = points.filter((p) => p.z < -0.42)
    expect(lever.length).toBeGreaterThan(0)
    for (const p of lever) {
      expect((p.y - 1.35) * way).toBeGreaterThan(0)
      // To the onlooker's right.
      expect(p.x).toBeLessThan(-0.15)
    }
    expect(Math.min(...points.map((p) => p.z))).toBeGreaterThan(-0.48)
  })

  it('keeps the grey box only for what lacks a piece', async () => {
    const { scene } = await dressed(lacking('ceiling_tile_missing'))
    expect(scene.getObjectsByProperty('name', 'ceiling')).toHaveLength(regionsOf(map).length)
    expect(scene.getObjectByName('walls')).toBeUndefined()
    expect(regions(scene).flatMap(meshes).some((m) => m.material === lib.piece('wall_panel_b')!.material)).toBe(true)
  })

  it('keeps the grey box for a piece that is there but cannot be drawn in one call', async () => {
    const odd = { has: () => true, piece: (n: string) => (n === 'floor_tile_b' || n === 'breaker_box_on' ? null : lib.piece(n)) } as unknown as AssetLibrary
    const { scene } = await dressed(odd)
    expect(scene.getObjectByName('floor')).toBeDefined()
    expect(scene.getObjectByName('walls')).toBeUndefined()
    expect(scene.getObjectByName('breaker off')).toBeDefined()
    expect(scene.getObjectByName('breaker_box')).toBeUndefined()
    expect(regions(scene).flatMap(meshes).some((m) => m.material === lib.piece('wall_panel_b')!.material)).toBe(true)
  })

    it('starts grey, and swaps region by region from the start outward, while the doors stay the same objects', async () => {
      const { scene, lights, view, shell } = setUp()
      const { gate } = shell
      gate.visible = false
      const rebake = vi.spyOn(lights, 'rebakeStatic')
      const freed = vi.fn()
      scene.getObjectsByProperty('name', 'walls').forEach((o) => (o as InstancedMesh).addEventListener('dispose', freed))
      const before = names(scene)
      const grey = () => scene.getObjectsByProperty('name', 'walls').length
      const total = regionsOf(map).length
      const order: string[] = []
      let carryOn: (() => void) | undefined
      view.post.compile = (things) => {
        order.push(things.name)
        return new Promise<void>((resolve) => (carryOn = resolve))
      }
      const dressing = shell.dress(lib, view)
      await vi.waitFor(() => expect(order).toHaveLength(1))
      expect(scene.getObjectByName('light housings')!.visible).toBe(true)
      expect(scene.getObjectByName('breaker off')).toBeDefined()
      for (let done = 0; done < total; done++) {
        carryOn!()
        await vi.waitFor(() => expect(order).toHaveLength(done + 2))
        expect(scene.getObjectByName('breaker_box')).toBeDefined()
        expect(grey()).toBe(total - done)
        expect(names(scene)).toEqual(before)
      }
      expect(order.slice(1)).toEqual(regionsOf(map, map.spawns[0]).map(({ id }) => `region ${id}`))
      expect(rebake).not.toHaveBeenCalled()
      carryOn!()
      await dressing
      expect(grey()).toBe(0)
      expect(freed).not.toHaveBeenCalled()
      disposeTree(shell.remove())
      expect(freed).toHaveBeenCalledTimes(total)
      expect(shell.gate).toBe(gate)
      expect(gate.visible).toBe(false)
      expect(names(gate)).toEqual(['gate_shutter'])
      expect(names(shell.exitDoor)).toEqual(['gate_shutter'])
      expect(rebake).toHaveBeenCalledTimes(1)
      expect(scene.getObjectByName('light housings')!.visible).toBe(false)
      expect(scene.getObjectByName('exit sign')!.visible).toBe(false)
      expect(scene.getObjectByName('light tubes')!.visible).toBe(true)
    })

    it('has everything there is to see and do in grey when the kit did not load', async () => {
      const { scene, shell } = setUp()
      const before = names(scene)
      const walls = scene.getObjectByName('walls')
      await shell.dress({ has: () => false, piece: () => null } as unknown as AssetLibrary, setUp().view)
      expect(names(scene)).toEqual(before)
      expect(scene.getObjectByName('walls')).toBe(walls)
      expect(scene.getObjectByName('light housings')!.visible).toBe(true)
      for (const name of ['breaker off', 'gate', 'exit door', 'cover']) expect(scene.getObjectByName(name), name).toBeDefined()
    })

    /** Where the instances of a mesh are that are not shrunk to nothing. */
    const shown = (scene: Scene, name: string) => {
      const mesh = scene.getObjectByName(name) as InstancedMesh
      const m = new Matrix4()
      return Array.from({ length: mesh.count }, (_, i) => (mesh.getMatrixAt(i, m), m.determinant() > 0))
    }

    it.each([['grey', 'breaker on', 'breaker off'], ['kit', 'breaker_box_on', 'breaker_box']])('swaps a %s breaker box once it is thrown, before or after the kit is there', async (kind, on, off) => {
      const { scene, view, shell } = setUp()
      shell.setBreakers(0b010)
      if (kind === 'kit') await shell.dress(lib, view)
      const check = (thrown: boolean[]) => {
        for (const name of [on, 'breaker lamps']) expect(shown(scene, name)).toEqual(thrown)
        for (const name of [off]) expect(shown(scene, name)).toEqual(thrown.map((t) => !t))
      }
      check([false, true, false])
      shell.setBreakers(0b011)
      check([true, true, false])
      expect((scene.getObjectByName(on) as InstancedMesh).boundingSphere!.radius).toBeGreaterThan(5)
    })

    it.each(['before', 'after'])('lights the exit sign when the power comes %s the kit, and not until then', async (when) => {
      const { scene, view, shell } = setUp()
      const lit = () => ['exit', 'exit_sign', 'exit_sign_dead'].map((name) => scene.getObjectByName(name)?.visible)
      expect(lit()).toEqual([false, undefined, undefined])
      if (when === 'before') shell.setExitOpen(true)
      await shell.dress(lib, view)
      if (when === 'after') {
        expect(lit()).toEqual([false, false, true])
        shell.setExitOpen(true)
      }
      expect(lit()).toEqual([true, true, false])
    })

    it('still swaps when preparing the models fails, and never once disposed', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const failing = setUp()
      failing.view.post.compile = async () => Promise.reject(new Error('no'))
      await failing.shell.dress(lib, failing.view)
      expect(warn).toHaveBeenCalled()
      warn.mockRestore()
      expect(failing.scene.getObjectByName('walls')).toBeUndefined()
      expect(regions(failing.scene).flatMap(meshes).length).toBeGreaterThan(0)
      const gone = setUp()
      const dressing = gone.shell.dress(lib, gone.view)
      gone.shell.remove()
      await dressing
      expect(regions(gone.scene)).toEqual([])
      expect(gone.scene.getObjectByName('walls')).toBeUndefined()
    })

    it.each(['before', 'during', 'after'])('shows the dead tubes of a light seed that comes %s the swap', async (when) => {
      const { scene, view, shell } = setUp()
      if (when === 'before') shell.setLightSeed(99)
      const dressing = shell.dress(lib, view)
      if (when === 'during') shell.setLightSeed(99)
      await dressing
      if (when === 'after') shell.setLightSeed(99)
      const lit = planLights(map, 99).filter(works).length
      expect((scene.getObjectByName('tube_fixture') as InstancedMesh).count).toBe(lit)
      expect((scene.getObjectByName('tube_fixture_dead') as InstancedMesh).count).toBe(map.lights.length - lit)
      expect(scene.getObjectsByProperty('name', 'tube_fixture')).toHaveLength(1)
    })

    it('leaves the geometry and materials of the library to the library', async () => {
      const own = await AssetLibrary.load('/assets/', ['kit'], { createLoader: async () => ({ loadAsync: loadCommittedPack }) })
      const { scene, view, shell } = setUp()
      await shell.dress(own, view)
      const wall = own.piece('wall_panel_b')!
      const freed = vi.fn()
      wall.geometry.addEventListener('dispose', freed)
      wall.material.addEventListener('dispose', freed)
      const buffers = vi.fn()
      const merged = regions(scene).flatMap(meshes)
      merged.forEach((m) => m.geometry.addEventListener('dispose', buffers))
      disposeTree(scene)
      expect(freed).not.toHaveBeenCalled()
      expect(buffers).toHaveBeenCalledTimes(merged.length)
      own.dispose()
      expect(freed).toHaveBeenCalledTimes(2)
    })
})
