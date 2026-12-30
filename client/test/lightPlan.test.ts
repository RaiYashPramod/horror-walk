import { describe, expect, it } from 'vitest'
import { type Fixture, isLit, type LightStage, planLights, works } from '../src/render/lightPlan'
import { type MallMap, ROOM_BREAKER, ROOM_LOBBY } from '../src/sim/map'
import { mazes } from './mazes'

const STAGES: LightStage[] = [0, 1, 2]

describe.each(mazes)('planLights on %s', (_name, map) => {
  const plan = planLights(map, 312)
  const corridor = plan.filter((f) => !f.room)
  const lit = (list: Fixture[], stage: LightStage, powered = 0) => list.filter((f) => isLit(f, stage, powered))
  const inKind = (test: (kind: number) => boolean) => plan.filter((f) => f.room && test(map.roomAt(f.at)!.kind))

  /** Metres on foot from some fixtures to everything, by cell. */
  const onFoot = (from: Fixture[]) => {
    const steps = new Map<string, number>()
    let edge = from.map((f) => map.cellOf(f.at))
    for (const { c, r } of edge) steps.set(`${c},${r}`, 0)
    for (let d = map.cell; edge.length; d += map.cell) {
      edge = edge.flatMap(({ c, r }) => [[0, 1], [1, 0], [0, -1], [-1, 0]].map(([dc, dr]) => ({ c: c + dc!, r: r + dr! }))).filter(({ c, r }) => {
        if (steps.has(`${c},${r}`) || map.blocked(c, r, { gate: true, exit: true })) return false
        steps.set(`${c},${r}`, d)
        return true
      })
    }
    return (f: Fixture) => steps.get(`${map.cellOf(f.at).c},${map.cellOf(f.at).r}`)!
  }

  it('depends on the map and the seed and nothing else', () => {
    expect(planLights(map, 313)).not.toEqual(plan)
    // Worked out again, as the last answer was another.
    const again = planLights(map, 312)
    expect(again).not.toBe(plan)
    expect(again).toEqual(plan)
    expect(plan.map((f) => f.at)).toEqual(map.lights)
  })

  it('starts with about a quarter of the corridor tubes, and loses half of the rest at each stage', () => {
    const [n0, n1, n2] = STAGES.map((stage) => lit(corridor, stage).length) as [number, number, number]
    expect(n0 / corridor.length).toBeGreaterThan(0.18)
    expect(n0 / corridor.length).toBeLessThan(0.3)
    // A few more stay where they are the last to show the way.
    expect(n1).toBeGreaterThanOrEqual(Math.round(n0 / 2))
    expect(n2).toBeGreaterThanOrEqual(Math.round(n1 / 2))
    const goals = map.breakers.length + 1
    expect(n1).toBeLessThanOrEqual(Math.max(Math.round(n0 / 2), 2 * goals))
    expect(n1).toBeLessThan(n0)
    expect(n2).toBeLessThanOrEqual(n1)
    for (const f of corridor) if (isLit(f, 2, 0)) expect(isLit(f, 1, 0) && isLit(f, 0, 0)).toBe(true)
  })

  it('leaves a light within 12 m of every door of a breaker room and of the exit, if there was one at the start', () => {
    const open = { gate: true, exit: true }
    const outside = (at: { c: number; r: number }) => !map.roomAt({ x: (at.c + 0.5) * map.cell, z: (at.r + 0.5) * map.cell })
    // Every cell that one steps on when leaving such a room, and those of the exit.
    const goals = [map.exitCells[0]!]
    for (const room of map.rooms.filter(({ kind }) => kind === ROOM_BREAKER)) {
      for (let r = room.r; r < room.r + room.h; r++) for (let c = room.c; c < room.c + room.w; c++) {
        for (const [i, j] of [[0, 1], [1, 0], [0, -1], [-1, 0]] as const) {
          const at = { c: c + i, r: r + j }
          // The first cell of the doorway, so that each is counted once.
          if (!map.blocked(at.c, at.r, open) && outside(at) && map.blocked(at.c - Math.abs(j), at.r - Math.abs(i), open)) goals.push(at)
        }
      }
    }
    expect(goals.length).toBeGreaterThan(3)
    for (const seed of [312, 1, 2, 3, 4, 5, 6, 7]) {
      const tubes = planLights(map, seed).filter((f) => !f.room)
      for (const goal of goals) {
        const far = onFoot([{ at: { x: (goal.c + 0.5) * map.cell, z: (goal.r + 0.5) * map.cell } } as Fixture])
        // The planner measures from the nearest cell of the doorway, which is up to 1.5 m closer.
        const near = (stage: LightStage, reach: number) => lit(tubes, stage).filter((f) => far(f) <= reach).length
        if (near(0, 12)) for (const stage of [1, 2] as const) expect(near(stage, 13.5), `seed ${seed}, ${goal.c},${goal.r}`).toBeGreaterThan(0)
      }
    }
  })

  it('has them in runs of two or three, with at least 15 m of dark between runs and from the lobby', () => {
    const left = new Set(lit(corridor, 0))
    const lobby = inKind((kind) => kind === ROOM_LOBBY)
    while (left.size) {
      const run = [[...left][0]!]
      for (const f of run) {
        const far = onFoot([f])
        for (const other of left) if (!run.includes(other) && far(other) <= 9) run.push(other)
      }
      for (const f of run) left.delete(f)
      expect(run.length).toBeGreaterThanOrEqual(2)
      expect(run.length).toBeLessThanOrEqual(3)
      const far = onFoot(run)
      for (const other of [...left, ...lobby]) expect(far(other)).toBeGreaterThanOrEqual(15)
    }
  })

  it('lights the lobby always, a breaker room only with power and then always, and at most one tube of a landmark', () => {
    const lobby = inKind((kind) => kind === ROOM_LOBBY)
    expect(lobby).toHaveLength(2)
    for (const stage of STAGES) {
      expect(lit(lobby, stage)).toHaveLength(2)
      map.breakers.forEach((at, id) => {
        const room = plan.filter((f) => map.roomAt(f.at) === map.roomAt(at))
        expect(room.length).toBeGreaterThanOrEqual(2)
        for (let bits = 0; bits < 8; bits++) expect(lit(room, stage, bits)).toHaveLength((bits >> id) & 1 ? room.length : 0)
      })
      for (const room of map.rooms.filter(({ kind }) => kind !== ROOM_LOBBY && kind !== ROOM_BREAKER)) {
        const on = lit(plan.filter((f) => map.roomAt(f.at) === room), stage, 7)
        expect(on.length).toBeLessThanOrEqual(1)
        for (const f of on) expect(f.faulty).toBe(true)
      }
    }
    for (const f of plan) expect(works(f)).toBe(STAGES.some((stage) => isLit(f, stage, 7)))
  })
})

it('leaves some working tubes faulty, but not most', () => {
  const lit = mazes.flatMap(([, map]) => planLights(map, 312).filter((f) => !f.room && isLit(f, 0, 0)))
  const share = lit.filter((f) => f.faulty).length / lit.length
  expect(share).toBeGreaterThan(0.15)
  expect(share).toBeLessThan(0.45)
})

describe('how far the dark goes', () => {
  /** Metres on foot from the nearest lit tube, whatever room it is in, for every cell of the corridors. */
  const dark = (map: MallMap, seed: number, stage: LightStage) => {
    const steps = new Int32Array(map.w * map.h).fill(-1)
    const queue = planLights(map, seed).filter((f) => isLit(f, stage, 0)).map((f) => map.cellOf(f.at))
    for (const { c, r } of queue) steps[r * map.w + c] = 0
    const out: number[] = []
    for (const { c, r } of queue) {
      const d = steps[r * map.w + c]! * map.cell
      if (!map.roomAt({ x: (c + 0.5) * map.cell, z: (r + 0.5) * map.cell })) out.push(d)
      for (const [i, j] of [[0, 1], [1, 0], [0, -1], [-1, 0]] as const) {
        const key = (r + j) * map.w + c + i
        if (map.blocked(c + i, r + j, { gate: true, exit: true }) || steps[key]! >= 0) continue
        steps[key] = steps[r * map.w + c]! + 1
        queue.push({ c: c + i, r: r + j })
      }
    }
    return { farthest: Math.max(...out), beyond25: out.filter((d) => d > 25).length / out.length }
  }
  const SEEDS = [1, 2, 3, 4, 5, 6, 7, 312]

  it.each(mazes)('leaves no corridor of %s more than 35 m from a lit tube at the start, and little of it beyond 25 m', (_name, map) => {
    for (const seed of [map.seed, ...SEEDS]) {
      const { farthest, beyond25 } = dark(map, seed, 0)
      expect(farthest, `seed ${seed}`).toBeLessThanOrEqual(35)
      expect(beyond25, `seed ${seed}`).toBeLessThanOrEqual(0.1)
    }
  })

  it('means it to get far worse as the lights fail: the late round is played in the dark', () => {
    const worst = ([1, 2] as const).map((stage) => Math.max(...mazes.flatMap(([, map]) => [map.seed, ...SEEDS].map((seed) => dark(map, seed, stage).farthest))))
    expect(worst).toEqual([57, 74])
  })
})
