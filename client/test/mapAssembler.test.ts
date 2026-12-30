import maze13 from '@shared/map/maze-13.json'
import { describe, expect, it } from 'vitest'
import { MapAssembler } from '../src/net/mapAssembler'
import { MallMap, MapError, type MapDataPart } from '../src/sim/map'
import { mapParts } from './fakeNet'

const big = MallMap.parse(maze13)
const small = MallMap.parse({ seed: 9, cell: 0.5, w: 4, h: 3, rows: ['####', '#B.#', '####'] })
/** What each message gives: the width of a map, or null. */
const feed = (a: MapAssembler, parts: MapDataPart[]) => parts.map((p) => a.add(p)?.w ?? null)

describe('MapAssembler', () => {
  it.each([[[0, 1, 2]], [[2, 1, 0]], [[1, 2, 0]], [[0, 2, 1]]])('takes parts in the order %j', (order) => {
    const parts = mapParts(big, 3)
    expect(feed(new MapAssembler(), order.map((i) => parts[i]!))).toEqual([null, null, 104])
  })

  it('ignores a part it has', () => {
    const [p, q, r] = mapParts(big, 3) as [MapDataPart, MapDataPart, MapDataPart]
    expect(feed(new MapAssembler(), [p, p, q, q, p, r])).toEqual([null, null, null, null, null, 104])
  })

  it('drops an unfinished map when another begins', () => {
    const [p, q] = mapParts(big, 2) as [MapDataPart, MapDataPart]
    const [s, t] = mapParts(small, 2) as [MapDataPart, MapDataPart]
    expect(feed(new MapAssembler(), [p, s, t, ...mapParts(small), p, q])).toEqual([null, null, 4, 4, null, 104])
  })

  it('does not take a late copy of an old part for one of the next map', () => {
    const [p, q] = mapParts(big, 2) as [MapDataPart, MapDataPart]
    const [s, t] = mapParts(small, 2) as [MapDataPart, MapDataPart]
    expect(feed(new MapAssembler(), [p, q, q, s, t])).toEqual([null, 104, null, null, 4])
  })

  it('throws on what can never be a map, and goes on with the next', () => {
    const a = new MapAssembler()
    const [p] = mapParts(small) as [MapDataPart]
    for (const bad of [{ ...p, parts: 0 }, { ...p, part: 3 }, { ...p, head: null }, { ...p, runs: p.runs.slice(1) }]) {
      expect(() => a.add(bad)).toThrow(MapError)
      expect(a.add(p)?.w).toBe(4)
    }
  })
})
