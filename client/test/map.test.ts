import maze9 from '@shared/map/maze-9.json'
import maze13 from '@shared/map/maze-13.json'
import { describe, expect, it } from 'vitest'
import { MallMap, MapError, type MapDataPart } from '../src/sim/map'
import { mapParts } from './fakeNet'

const SHUT = { gate: false, exit: false }
const OPEN = { gate: true, exit: true }

// Every cell type. 8 × 5 cells of 0.5 m.
const rows = [
  '########',
  '#P.cE.l#',
  '#L.G.M.#',
  '#BX.B..#',
  '####    ',
]
const raw = { seed: 7, cell: 0.5, w: 8, h: 5, rows }
const map = MallMap.parse(raw)

describe('MallMap.parse', () => {
  it('collects spawns and lights as cell centres', () => {
    expect(map.seed).toBe(7)
    expect([map.cell, map.w, map.h]).toEqual([0.5, 8, 5])
    expect(map.spawns).toEqual([{ x: 0.75, z: 0.75 }])
    expect(map.breakers).toEqual([{ x: 0.75, z: 1.75 }, { x: 2.25, z: 1.75 }])
    expect(map.exitCells).toEqual([{ c: 4, r: 1 }])
    expect(map.entitySpawns).toEqual([{ x: 2.75, z: 1.25 }])
    expect(map.lights).toEqual([{ x: 3.25, z: 0.75 }])
  })

  it.each([
    ['ragged row', { ...raw, rows: [rows[0], '#..#', ...rows.slice(2)] }],
    ['unknown character', { ...raw, rows: [rows[0], '#P.?E.l#', ...rows.slice(2)] }],
    ['wrong h', { ...raw, h: 6 }],
    ['wrong w', { ...raw, w: 9 }],
    ['zero cell', { ...raw, cell: 0 }],
    ['a seed that is no number', { ...raw, seed: 'x' }],
    ['non-string row', { ...raw, rows: [1, 2, 3, 4, 5] }],
    ['string input', 'nope'],
    ['null input', null],
    ['array input', []],
  ])('throws MapError on %s', (_name, input) => {
    expect(() => MallMap.parse(input)).toThrow(MapError)
  })

  it('parses the sample mazes', () => {
    for (const json of [maze9, maze13]) {
      const maze = MallMap.parse(json)
      expect([maze.spawns.length, maze.breakers.length, maze.exitCells.length]).toEqual([4, 3, 4])
      expect(maze.rooms[0]).toEqual({ id: 0, kind: 0, c: expect.any(Number), r: expect.any(Number), w: 12, h: 12 })
    }
  })
})

describe('MallMap.fromMapData', () => {
  const same = (a: MallMap, b: MallMap) => {
    expect([a.w, a.h, a.cell, a.seed, a.rooms, a.breakers, a.lights, a.spawns, a.exitCells]).toEqual([b.w, b.h, b.cell, b.seed, b.rooms, b.breakers, b.lights, b.spawns, b.exitCells])
    for (let r = 0; r < b.h; r++) for (let c = 0; c < b.w; c++) if (a.kindAt(c, r) !== b.kindAt(c, r)) throw new Error(`${c},${r}`)
  }

  it.each([1, 2, 5])('gives the map that was cut into %i parts', (n) => {
    for (const json of [maze9, maze13, raw]) {
      const map = MallMap.parse(json)
      same(MallMap.fromMapData(mapParts(map, n)), map)
    }
  })

  const [whole] = mapParts(map) as [MapDataPart]
  const runs = (...bytes: number[]) => [{ ...whole, runs: Uint8Array.from(bytes) }]
  it.each([
    ['no parts', []],
    ['no header', [{ ...whole, head: null }]],
    ['no size', [{ ...whole, head: { ...whole.head!, w: 0 } }]],
    ['a run of nothing', runs(0, 0x23, 40, 0x23)],
    ['half a run', runs(40, 0x23, 1)],
    ['too few cells', runs(39, 0x23)],
    ['too many cells', runs(41, 0x23)],
    ['a missing part', mapParts(map, 3).slice(0, 2)],
    ['parts out of order', mapParts(map, 3).reverse()],
  ])('throws MapError on %s', (_, parts) => {
    expect(() => MallMap.fromMapData(parts)).toThrow(MapError)
  })

  it('walks on cells it does not know, and counts them', () => {
    const odd = MallMap.fromMapData(runs(20, 0x23, 3, 0x3f, 17, 0x23))
    expect(odd.unknownCells).toBe(3)
    expect(odd.kindAt(4, 2)).toBe('.')
    expect(odd.blocked(4, 2, SHUT)).toBe(false)
    expect(map.unknownCells).toBe(0)
  })
})

describe('MallMap queries', () => {
  it('reads kinds, with space out of range', () => {
    expect(map.kindAt(0, 0)).toBe('#')
    expect(map.kindAt(3, 1)).toBe('c')
    for (const [c, r] of [[-1, 0], [0, -1], [8, 0], [0, 5]] as const) expect(map.kindAt(c, r)).toBe(' ')
  })

  it('maps positions to cells, leaving the grid for bad input', () => {
    expect(map.cellOf({ x: 1.6, z: 0.49 })).toEqual({ c: 3, r: 0 })
    expect(map.cellOf({ x: -0.1, z: 99 })).toEqual({ c: -1, r: 5 })
    expect(map.cellOf({ x: NaN, z: Infinity })).toEqual({ c: -1, r: -1 })
  })

  it('blocks walls, outside and closed doors only', () => {
    expect(map.blocked(0, 0, OPEN)).toBe(true)
    expect(map.blocked(5, 4, OPEN)).toBe(true) // space
    expect(map.blocked(-1, 1, OPEN)).toBe(true)
    expect(map.blocked(3, 2, SHUT)).toBe(true) // gate
    expect(map.blocked(3, 2, OPEN)).toBe(false)
    expect(map.blocked(3, 2, { gate: true, exit: false })).toBe(false)
    expect(map.blocked(4, 1, { gate: true, exit: false })).toBe(true) // exit
    expect(map.blocked(4, 1, OPEN)).toBe(false)
    for (const [c, r] of [[1, 1], [2, 1], [3, 1], [6, 1], [1, 2], [5, 2], [1, 3], [2, 3]] as const) {
      expect(map.blocked(c, r, SHUT)).toBe(false)
    }
  })

  it('knows cover and exit cells', () => {
    expect(map.isCover(3, 1)).toBe(true)
    expect(map.isCover(4, 1)).toBe(false)
    expect(map.isExit(4, 1)).toBe(true)
    expect(map.isExit(3, 1)).toBe(false)
  })

  it('tests a circle against wall faces', () => {
    // The left wall's face is at x = 0.5.
    expect(map.circleBlocked({ x: 0.79, z: 1.25 }, 0.3, OPEN)).toBe(true)
    expect(map.circleBlocked({ x: 0.81, z: 1.25 }, 0.3, OPEN)).toBe(false)
    expect(map.circleBlocked({ x: NaN, z: 1.75 }, 0.3, OPEN)).toBe(true)
    expect(map.circleBlocked({ x: -5, z: 1.75 }, 0.3, OPEN)).toBe(true)
  })

  it('sees along open cells, not through walls, corners or closed doors', () => {
    const a = { x: 1.25, z: 1.25 }
    expect(map.lineClear(a, { x: 2.25, z: 1.25 }, OPEN)).toBe(true)
    expect(map.lineClear(a, { x: 2.25, z: 1.25 }, SHUT)).toBe(false)
    expect(map.lineClear(a, { x: 1.25, z: 1.75 }, SHUT)).toBe(true)
    expect(map.lineClear(a, { x: 0.25, z: 1.25 }, OPEN)).toBe(false)
    const corner = MallMap.parse({ cell: 0.5, w: 4, h: 4, rows: ['####', '#.##', '##.#', '####'] })
    expect(corner.lineClear({ x: 0.75, z: 0.75 }, { x: 1.25, z: 1.25 }, OPEN)).toBe(false)
  })
})
