import { Mesh, type Object3D, Scene, Vector3 } from 'three/webgpu'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settings } from '../src/game/settings'
import { disposeTree } from '../src/render/dispose'
import { planShell } from '../src/render/dressingPlan'
import { regionsOf } from '../src/render/regions'
import { paintAtlas, TILES } from '../src/render/stainAtlas'
import { byBreaker, corridorSteps, planStains, type Stain, stretches } from '../src/render/stainPlan'
import { OFF_FLOOR, OFF_WALL, stainGeometry, Stains } from '../src/render/stains'
import { TIERS } from '../src/render/tiers'
import { breakerMounts, FACINGS } from '../src/sim/openings'
import type { MallMap } from '../src/sim/map'
import { mazes } from './mazes'

const OPEN = { gate: true, exit: true }
const tiers = ['low', 'mid', 'high'] as const
const plan = (map: MallMap, tier: (typeof tiers)[number]) => planStains(map, TIERS[tier].stainEvery)
const [[, first], [, second]] = mazes as [[string, MallMap], [string, MallMap]]

/** Points all over a stain, a few centimetres apart, each `out` metres before its wall. */
function over(s: Stain, out: number): { x: number; z: number }[] {
  const [dc, dr] = FACINGS[s.facing]!
  const points: { x: number; z: number }[] = []
  for (let a = -s.wide / 2; a <= s.wide / 2 + 1e-9; a += s.wide / 24) {
    // To the right of whoever looks at the wall.
    const at = { x: s.x - dr * a, z: s.z + dc * a }
    if (!s.floor) points.push({ x: at.x + dc * out, z: at.z + dr * out })
    else for (const b of [-0.499, -0.25, 0, 0.25, 0.5]) points.push({ x: at.x + dc * b * s.tall, z: at.z + dr * b * s.tall })
  }
  return points
}

describe('planStains', () => {
  it('is the same for the same maze and another for another', () => {
    for (const [, map] of mazes.slice(0, 5)) expect(plan(map, 'high')).toEqual(plan(map, 'high'))
    expect(new Set(mazes.map(([, map]) => JSON.stringify(plan(map, 'mid')))).size).toBe(mazes.length)
  })

  it('shows on a lesser tier the first of what others see, so that nobody sees what is not there for them', () => {
    for (const [, map] of mazes) {
      const high = plan(map, 'high')
      for (const tier of ['low', 'mid'] as const) expect(plan(map, tier)).toEqual(high.slice(0, plan(map, tier).length))
    }
  })

  it.each(mazes)('stains one wall for every 4 to 6 stretches of corridor of %s on mid, and half of that on low', (_, map) => {
    const [low, mid, high] = tiers.map((tier) => plan(map, tier).length) as [number, number, number]
    const steps = corridorSteps(map)
    expect(steps / mid).toBeGreaterThan(4)
    expect(steps / mid).toBeLessThan(6)
    expect(low).toBeLessThanOrEqual(mid / 2 + 1)
    expect(low).toBeGreaterThan(3)
    expect(high).toBeGreaterThan(mid)
  })

  it.each(mazes)('keeps to whole, free wall in %s: nothing over an edge, on a door, a breaker, or behind a curtain', (_, map) => {
    const mounts = breakerMounts(map)
    const hung = planShell(map, { has: () => true }, map.seed).filter((p) => /^(wall_panel_a|shutter_)/.test(p.piece))
    for (const s of plan(map, 'high').flat()) {
      const what = `${s.tile} at ${s.x},${s.z}`
      for (const p of over(s, 0.02)) {
        const { c, r } = map.cellOf(p)
        expect(map.blocked(c, r, OPEN), what).toBe(false)
        expect('cEG'.includes(map.kindAt(c, r)), what).toBe(false)
      }
      const [dc, dr] = FACINGS[s.facing]!
      if (s.floor) {
        expect(s.y).toBe(0)
        continue
      }
      for (const p of over(s, -0.02)) expect(map.kindAt(map.cellOf(p).c, map.cellOf(p).r), what).toBe('#')
      expect(s.y - s.tall / 2, what).toBeGreaterThan(-1e-6)
      expect(s.y + s.tall / 2, what).toBeLessThan(2.4)
      for (const m of mounts) {
        if (!m || m.facing !== s.facing) continue
        const box = { x: (m.c + 0.5 + dc / 2) * map.cell, z: (m.r + 0.5 + dr / 2) * map.cell }
        // Half the box is 0.3 m.
        expect(Math.hypot(box.x - s.x, box.z - s.z), what).toBeGreaterThan(s.wide / 2 + 0.3)
      }
      for (const h of hung) {
        if (Math.round(h.rotY / (Math.PI / 2)) % 4 !== s.facing) continue
        const at = { x: h.x + dc * 0.25, z: h.z + dr * 0.25 }
        expect(Math.hypot(at.x - s.x, at.z - s.z), what).toBeGreaterThan(s.wide / 2 + 0.4)
      }
    }
  })

  it.each(mazes)('leaves the lobby of %s and the wall around the exit clean', (_, map) => {
    const lobby = map.rooms.find((o) => o.kind === 0)!
    for (const s of plan(map, 'high').flat()) {
      for (const p of over(s, 0.02)) {
        const { c, r } = map.cellOf(p)
        expect(c >= lobby.c - 1 && c <= lobby.c + lobby.w && r >= lobby.r - 1 && r <= lobby.r + lobby.h).toBe(false)
        for (const e of map.exitCells) expect(Math.max(Math.abs(e.c - c), Math.abs(e.r - r))).toBeGreaterThan(s.floor ? 0 : 3)
      }
    }
  })

  it('has hands the size of hands, whatever else varies', () => {
    for (const [, map] of mazes) {
      for (const s of plan(map, 'high').flat()) {
        if (s.tile === 'hand' || s.tile === 'hands') expect(Math.abs(s.tall / TILES[s.tile].tall - 1)).toBeLessThan(0.05)
      }
    }
  })

  it('has every kind over a few mazes, and a trail round a corner in each', () => {
    const seen = new Set<string>()
    for (const [name, map] of mazes) {
      const spots = plan(map, 'low')
      for (const s of plan(map, 'high').flat()) seen.add(s.tile)
      expect(new Set(spots[0]!.filter((s) => !s.floor).map((s) => s.facing)).size, name).toBe(2)
    }
    expect([...seen].sort()).toEqual(Object.keys(TILES).sort())
  })

  it('is half as dense again around the rooms of the breakers as elsewhere, for the wall there is', () => {
    let [near, all, nearWall, wall] = [0, 0, 0, 0]
    for (const [, map] of mazes) {
      for (const spot of plan(map, 'high')) {
        all++
        if (byBreaker(map, spot[0]!)) near++
      }
      for (const s of stretches(map)) {
        for (const { c, r } of s.cells) {
          wall++
          if (byBreaker(map, { x: (c + 0.5) * map.cell, z: (r + 0.5) * map.cell })) nearWall++
        }
      }
    }
    expect(near / nearWall).toBeGreaterThan(1.5 * ((all - near) / (wall - nearWall)))
  })
})

describe('paintAtlas', () => {
  const paint = (side: number) => {
    const painting = paintAtlas(side)
    for (;;) {
      const { done, value } = painting.next()
      if (done) return value
    }
  }

  it('is the same every time, a byte a texel, and clean where one picture ends and the next begins', () => {
    const [atlas, again] = [paint(512), paint(512)]
    expect(atlas).toEqual(again)
    expect(atlas).toHaveLength(512 * 512)
    for (const [name, t] of Object.entries(TILES)) {
      const at = (i: number, j: number) => atlas[(t.y * 64 + j) * 512 + t.x * 64 + i]!
      const [w, h] = [t.w * 64, t.h * 64]
      let most = 0
      for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) most = Math.max(most, at(i, j))
      expect(most, name).toBeGreaterThan(150)
      for (let j = 0; j < h; j++) expect(at(0, j) + at(w - 1, j), name).toBe(0)
      // The pool and the wall above it meet where the wall meets the floor.
      const row = (j: number) => Math.max(...Array.from({ length: w }, (_, i) => at(i, j)))
      expect(row(0) > 0, name).toBe(name === 'pool')
      expect(row(h - 1) > 0, name).toBe(name === 'soaked')
    }
  })

  it('stays within the budget of each tier', () => {
    expect(tiers.map((tier) => TIERS[tier].stainAtlas)).toEqual([512, 1024, 1024])
  })
})

it('turns every picture to whoever looks at it, the right way up, just off the wall or the floor', () => {
  const stains = plan(first, 'high').flat()
  const { position, normal, uv } = stainGeometry(stains).attributes
  const index = stainGeometry(stains).index!
  const corner = (i: number) => new Vector3().fromBufferAttribute(position!, i)
  stains.forEach((s, n) => {
    const [a, b, c] = [0, 1, 2].map((k) => corner(index.getX(n * 6 + k))) as [Vector3, Vector3, Vector3]
    const front = b.clone().sub(a).cross(c.clone().sub(a)).normalize()
    expect(front.distanceTo(new Vector3().fromBufferAttribute(normal!, n * 4))).toBeLessThan(1e-3)
    const middle = a.clone().add(c).multiplyScalar(0.5)
    const [dc, dr] = FACINGS[s.facing]!
    const off = s.floor ? new Vector3(0, OFF_FLOOR, 0) : new Vector3(dc * OFF_WALL, 0, -dr * OFF_WALL)
    expect(middle.distanceTo(new Vector3(s.x, s.y, -s.z).add(off))).toBeLessThan(1e-3)
    // The first corner is at the top of the picture, which on the floor is the edge by the wall.
    expect(uv!.getY(n * 4)).toBe(TILES[s.tile].y / 8)
    if (s.floor) expect((a.x - c.x) * dc - (a.z - c.z) * dr).toBeLessThan(0)
    else expect(a.y).toBeGreaterThan(b.y)
  })
})

describe('Stains', () => {
  let scene: Scene
  const compile = vi.fn(async (_: Object3D) => {})
  const make = (tier: (typeof tiers)[number] = 'low') => new Stains({ scene, post: { compile }, settings: TIERS[tier] })
  const shown = () => (scene.getObjectByName('stains')?.children ?? []) as Mesh[]
  const settled = () => vi.waitFor(() => expect(shown().length).toBeGreaterThan(0), { timeout: 5000 })

  beforeEach(() => {
    scene = new Scene()
    settings.reduceIntensity = false
  })
  afterEach(() => {
    settings.reduceIntensity = false
  })

  it.each(tiers)('draws at most one mesh a region on %s, all with one material that is lit like the wall', async (tier) => {
    const stains = make(tier)
    await stains.show(first)
    expect(shown().length).toBeGreaterThan(1)
    expect(shown().length).toBeLessThanOrEqual(regionsOf(first).length)
    expect(shown().reduce((n, m) => n + m.geometry.index!.count / 6, 0)).toBe(plan(first, tier).flat().length)
    const [material] = new Set(shown().map((m) => m.material as unknown as Record<string, unknown>))
    expect(new Set(shown().map((m) => m.material)).size).toBe(1)
    expect(material).toMatchObject({ isMeshStandardMaterial: true, transparent: true, depthWrite: false, polygonOffset: true, emissiveNode: null })
    for (const m of shown()) expect([m.castShadow, m.receiveShadow, m.frustumCulled]).toEqual([false, true, true])
    stains.dispose()
  })

  it('has none at all for whoever wants less intensity, and takes them down and puts them up as that changes', async () => {
    settings.reduceIntensity = true
    const stains = make()
    await stains.show(first)
    expect(scene.children).toEqual([])
    settings.reduceIntensity = false
    await settled()
    const freed = vi.fn()
    const before = shown().map((m) => m.name)
    for (const m of shown()) m.geometry.addEventListener('dispose', freed)
    settings.reduceIntensity = true
    expect(scene.children).toEqual([])
    expect(freed).toHaveBeenCalledTimes(before.length)
    settings.reduceIntensity = false
    await settled()
    expect(shown().map((m) => m.name)).toEqual(before)
    // Changed again before they are there.
    settings.reduceIntensity = true
    settings.reduceIntensity = false
    settings.reduceIntensity = true
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(scene.children).toEqual([])
    stains.dispose()
    settings.reduceIntensity = false
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(scene.children).toEqual([])
  })

  it('leaves nothing behind over ten mazes, one of them replaced before it was ready', async () => {
    const made = new Map<object, number>()
    compile.mockImplementation(async (things) => {
      things.traverse((o) => {
        if (!(o instanceof Mesh)) return
        made.set(o.geometry, 0)
        o.geometry.addEventListener('dispose', () => made.set(o.geometry, made.get(o.geometry)! + 1))
      })
    })
    const stains = make()
    const swap = (map: MallMap) => {
      const old = stains.remove()
      if (old) disposeTree(old)
      return stains.show(map)
    }
    for (let i = 0; i < 10; i++) {
      const showing = swap(i % 2 ? second : first)
      if (i === 4) continue
      await showing
      expect(scene.getObjectsByProperty('name', 'stains')).toHaveLength(1)
    }
    const { material } = shown()[0]!
    const lost = vi.fn()
    ;(material as Mesh['material'] & { addEventListener: (type: 'dispose', cb: () => void) => void }).addEventListener('dispose', lost)
    stains.dispose()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(scene.children).toEqual([])
    expect(made.size).toBeGreaterThan(10)
    expect([...made.values()].every((n) => n === 1)).toBe(true)
    // The one picture and its shader serve every maze.
    expect(lost).not.toHaveBeenCalled()
  })
})
