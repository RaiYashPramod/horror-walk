import { expect, test } from 'vitest'
import {
  MapError, ROOM_PLAIN, blocked, cell_of, circle_blocked, dist, is_cover, is_exit, line_clear, parse_map, type MapFault,
} from '../src/map.ts'
import { f } from '../src/num.ts'
import { MAP_TEST_OPEN, MAP_TEST_SHUT, at, fixture } from './helpers.ts'

const I32_MAX = 0x7fffffff

/** A 3x2 map with `rows` spliced in as the JSON array body. */
const tiny = (rows: string): string => `{"id":1,"cell":0.5,"w":3,"h":2,"rows":[${rows}]}`

function check_parse_error(json: string, want: MapFault): void {
  let got: unknown
  try {
    parse_map(json)
  } catch (e) {
    got = e
  }
  expect(got).toBeInstanceOf(MapError)
  expect((got as MapError).fault).toEqual(want)
}

test('fixture parses', () => {
  const m = fixture()
  expect(m.id).toBe(99)
  expect(m.cell).toBe(0.5)
  expect(m.w).toBe(24)
  expect(m.h).toBe(16)
  expect(m.kinds.length).toBe(384)
  expect(m.spawns.length).toBe(4)
  expect(m.entity_spawns.length).toBe(2)
  // Row-major order, cell centres.
  expect(m.spawns[0]).toEqual({ x: 1.25, z: 1.25 })
  // The items of a hand-made map are only floor.
  expect(m.wander).toEqual([])
})

test('cell_of floors to the grid and leaves the map for bad input', () => {
  const m = fixture()
  expect(cell_of(m, at(4.01, 0.99))).toEqual({ c: 8, r: 1 })
  expect(cell_of(m, at(-0.1, 0.1)).c).toBe(-1)
  expect(cell_of(m, at(NaN, 1)).c).toBe(-1)
  expect(cell_of(m, at(1.0e30, 1)).c).toBe(24)
})

test('blocked: walls, outside, out of range, and the gate only while closed', () => {
  const m = fixture()
  expect(blocked(m, { c: 0, r: 0 }, MAP_TEST_OPEN)).toBe(true)
  expect(blocked(m, { c: 5, r: 15 }, MAP_TEST_OPEN)).toBe(true)
  expect(blocked(m, { c: -1, r: 1 }, MAP_TEST_OPEN)).toBe(true)
  expect(blocked(m, { c: 1, r: -1 }, MAP_TEST_OPEN)).toBe(true)
  expect(blocked(m, { c: 24, r: 1 }, MAP_TEST_OPEN)).toBe(true)
  expect(blocked(m, { c: 1, r: 16 }, MAP_TEST_OPEN)).toBe(true)
  expect(blocked(m, { c: I32_MAX, r: I32_MAX }, MAP_TEST_OPEN)).toBe(true)
  expect(blocked(m, { c: 1, r: 1 }, MAP_TEST_SHUT)).toBe(false)
  expect(blocked(m, { c: 10, r: 10 }, MAP_TEST_SHUT)).toBe(true)
  expect(blocked(m, { c: 10, r: 10 }, MAP_TEST_OPEN)).toBe(false)
})

test('cover and exit cells', () => {
  const m = fixture()
  expect(is_cover(m, { c: 16, r: 5 })).toBe(true)
  expect(is_cover(m, { c: 1, r: 1 })).toBe(false)
  expect(is_cover(m, { c: -1, r: 5 })).toBe(false)
  expect(is_exit(m, { c: 22, r: 12 })).toBe(true)
  expect(is_exit(m, { c: 1, r: 1 })).toBe(false)
  expect(is_exit(m, { c: 99, r: 99 })).toBe(false)
  expect(blocked(m, { c: 16, r: 5 }, MAP_TEST_SHUT)).toBe(false)
  expect(blocked(m, { c: 22, r: 12 }, MAP_TEST_SHUT)).toBe(false)
})

test('circle_blocked uses the radius against cell faces', () => {
  const m = fixture()
  const r = f(0.3)
  // The pillar's west face is at x = 4.0.
  expect(circle_blocked(m, at(3.71, 2.75), r, MAP_TEST_OPEN)).toBe(true)
  expect(circle_blocked(m, at(3.69, 2.75), r, MAP_TEST_OPEN)).toBe(false)
  // Diagonally off its corner (4.0, 2.0): inside the bounding box, outside the circle.
  expect(circle_blocked(m, at(3.75, 1.75), r, MAP_TEST_OPEN)).toBe(false)
  expect(circle_blocked(m, at(3.85, 1.85), r, MAP_TEST_OPEN)).toBe(true)
  // The gate, closed then open.
  expect(circle_blocked(m, at(5.75, 4.8), r, MAP_TEST_SHUT)).toBe(true)
  expect(circle_blocked(m, at(5.75, 4.8), r, MAP_TEST_OPEN)).toBe(false)
  expect(circle_blocked(m, at(-50, 1), r, MAP_TEST_OPEN)).toBe(true)
  expect(circle_blocked(m, at(NaN, 1), r, MAP_TEST_OPEN)).toBe(true)
})

test('line_clear along rows, through walls, past corners', () => {
  const m = fixture()
  expect(line_clear(m, at(0.75, 0.75), at(11.25, 0.75), MAP_TEST_OPEN)).toBe(true)
  expect(line_clear(m, at(1, 2.75), at(8, 2.75), MAP_TEST_OPEN)).toBe(false)
  expect(line_clear(m, at(8, 2.75), at(1, 2.75), MAP_TEST_OPEN)).toBe(false)
  // Exactly through the pillar corner (4.0, 2.0), both directions.
  expect(line_clear(m, at(3.5, 2.5), at(4.5, 1.5), MAP_TEST_OPEN)).toBe(false)
  expect(line_clear(m, at(4.5, 1.5), at(3.5, 2.5), MAP_TEST_OPEN)).toBe(false)
  // The same diagonal moved 5 cm off the corner.
  expect(line_clear(m, at(3.45, 2.5), at(4.45, 1.5), MAP_TEST_OPEN)).toBe(true)
  // Vertical, through the gate.
  expect(line_clear(m, at(5.75, 4.25), at(5.75, 5.75), MAP_TEST_SHUT)).toBe(false)
  expect(line_clear(m, at(5.75, 4.25), at(5.75, 5.75), MAP_TEST_OPEN)).toBe(true)
  expect(line_clear(m, at(1.25, 1.25), at(1.25, 1.25), MAP_TEST_OPEN)).toBe(true)
  expect(line_clear(m, at(4.75, 2.75), at(4.75, 2.75), MAP_TEST_OPEN)).toBe(false)
  expect(line_clear(m, at(1.25, 1.25), at(1.0e30, 1.25), MAP_TEST_OPEN)).toBe(false)
  expect(line_clear(m, at(NaN, 1.25), at(1.25, 1.25), MAP_TEST_OPEN)).toBe(false)
})

test('dist is euclidean', () => {
  expect(dist(at(1, 1), at(4, 5))).toBe(5)
})

test('parse accepts a minimal map', () => {
  const m = parse_map(tiny('"#L#","..."'))
  expect([m.w, m.h]).toEqual([3, 2])
  expect(blocked(m, { c: 1, r: 0 }, MAP_TEST_SHUT)).toBe(false)
})

test('an exit cell is walked on, seen through and stood in only while the exit is open', () => {
  const m = parse_map(tiny('".E.",".E."'))
  const shut = { gate: true, exit: false }
  expect(m.exit_cells.length).toBe(2)
  expect(m.exit_cells[1]).toEqual({ c: 1, r: 1 })
  expect(blocked(m, { c: 1, r: 0 }, shut)).toBe(true)
  expect(blocked(m, { c: 1, r: 0 }, MAP_TEST_SHUT)).toBe(false)
  expect(circle_blocked(m, at(0.3, 0.5), 0.25, shut)).toBe(true)
  expect(line_clear(m, at(0.25, 0.25), at(1.25, 0.25), shut)).toBe(false)
  expect(line_clear(m, at(0.25, 0.25), at(1.25, 0.25), MAP_TEST_SHUT)).toBe(true)
})

test('parse accepts breakers, item spots, rooms and a seed', () => {
  const m = parse_map(tiny('"BX.","..B"'))
  expect(m.breakers.length).toBe(2)
  expect(m.breakers[1]).toEqual({ x: 1.25, z: 0.75 })
  expect(blocked(m, { c: 0, r: 0 }, MAP_TEST_SHUT)).toBe(false)
  expect(blocked(m, { c: 1, r: 0 }, MAP_TEST_SHUT)).toBe(false)
  expect(m.rooms).toEqual([])
  expect(m.seed).toBe(0n)
  const full = parse_map(map_test_room(1, 2))
  expect(full.rooms.length).toBe(1)
  expect(full.rooms[0]!.kind).toBe(ROOM_PLAIN)
  expect(full.seed).toBe(18446744073709551615n)
  // Off the grid, or without a floor.
  check_parse_error(map_test_room(2, 2), { kind: 'BadSize' })
  check_parse_error(map_test_room(-1, 2), { kind: 'BadSize' })
  check_parse_error(map_test_room(1, 0), { kind: 'BadSize' })
  check_parse_error(map_test_room(2147483647, 2147483647), { kind: 'BadSize' })
})

/** A 3x2 map with one room of `w` x 2 cells at column `c`. */
function map_test_room(c: number, w: number): string {
  return `{"id":1,"cell":0.5,"w":3,"h":2,"rows":["...","..."],"seed":18446744073709551615,`
    + `"rooms":[{"id":0,"kind":2,"c":${c},"r":0,"w":${w},"h":2}]}`
}

test('parse rejects bad files with MapError', () => {
  check_parse_error('not json', { kind: 'BadJson' })
  check_parse_error('{"id":1}', { kind: 'BadJson' })
  check_parse_error(tiny('"###","##"'), { kind: 'BadRow', row: 1 })
  check_parse_error(tiny('"###","####"'), { kind: 'BadRow', row: 1 })
  check_parse_error(tiny('"###","#x#"'), { kind: 'UnknownCell', row: 1, col: 1 })
  check_parse_error(tiny('"###"'), { kind: 'BadSize' })
  check_parse_error('{"id":1,"cell":0.0,"w":1,"h":1,"rows":["."]}', { kind: 'BadSize' })
  check_parse_error('{"id":1,"cell":0.5,"w":0,"h":0,"rows":[]}', { kind: 'BadSize' })
})

test('the places to wander to are the items, the breakers and the middles of rooms', () => {
  const m = parse_map(map_test_rooms())
  expect(m.wander).toEqual([at(1.75, 0.25), at(0.75, 0.75), at(0.25, 1.25), at(1.25, 1.25)])
})

/**
 * A 5x4 map with an item, a breaker, a hand-made map's item and two rooms, of which the last has a wall in its middle.
 */
function map_test_rooms(): string {
  const rows = '"#L.X.",".B...","X....","....#"'
  const rooms = '{"id":0,"kind":2,"c":1,"r":1,"w":3,"h":3},{"id":1,"kind":2,"c":4,"r":3,"w":1,"h":1}'
  return `{"id":1,"cell":0.5,"w":5,"h":4,"rows":[${rows}],"rooms":[${rooms}]}`
}

test('a field of the wrong type or range is BadJson', () => {
  const map = (fields: string): string => `{${fields},"w":1,"h":1,"rows":["."]}`
  for (const fields of [
    '"id":1.0,"cell":0.5', '"id":1e0,"cell":0.5', '"id":-0,"cell":0.5', '"id":4294967296,"cell":0.5',
    '"id":"1","cell":0.5', '"id":1,"cell":"0.5"', '"id":1,"cell":1e99', '"id":1,"cell":null',
    '"id":1,"cell":0.5,"seed":null', '"id":1,"cell":0.5,"rooms":null', '"id":1,"cell":0.5,"seed":18446744073709551616',
    '"id":1,"cell":0.5,"seed":-1', '"id":1,"cell":0.5,"rooms":[{"id":256,"kind":2,"c":0,"r":0,"w":1,"h":1}]',
    '"id":1,"cell":0.5,"rooms":[{"id":0,"kind":2,"c":0,"r":0,"w":1}]',
  ]) check_parse_error(map(fields), { kind: 'BadJson' })
  expect(parse_map(map('"id":1,"cell":1')).cell).toBe(1)
  expect(parse_map(map('"id":1,"cell":0.5,"extra":[1]')).id).toBe(1)
})
