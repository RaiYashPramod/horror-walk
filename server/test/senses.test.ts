import { expect, test } from 'vitest'
import { parse_map, type MallMap, type Vec2 } from '../src/map.ts'
import type { PlayerState } from '../src/move.ts'
import { F32_PI, f } from '../src/num.ts'
import { hears, noise_of, sees } from '../src/senses.ts'
import { MAP_TEST_OPEN, MAP_TEST_SHUT, at, fresh as senses_test_player } from './helpers.ts'

/** Where the eye or ear stands in the open maps below: room for 36 m along +z and +x. */
const SENSES_TEST_AT = 2.25

interface SensesTestMark {
  c: number
  r: number
  kind: string
}

/** An 80 x 80 cell (40 m) open floor, with `marks` painted on. */
function senses_test_map(marks: SensesTestMark[]): MallMap {
  const rows = Array.from({ length: 80 }, (_, r) =>
    Array.from({ length: 80 }, (_, c) => marks.find((k) => k.c === c && k.r === r)?.kind ?? '.').join(''))
  return parse_map(JSON.stringify({ id: 1, cell: 0.5, w: 80, h: 80, rows }))
}

const senses_test_eye = (): Vec2 => at(SENSES_TEST_AT, SENSES_TEST_AT)

/** A target `metres` from the eye, `degrees` off +z toward +x. */
function senses_test_target(metres: number, degrees: number): PlayerState {
  const a = f(f(degrees * F32_PI) / 180)
  return senses_test_player(
    SENSES_TEST_AT + f(f(metres) * f(Math.sin(a))), SENSES_TEST_AT + f(f(metres) * f(Math.cos(a))),
  )
}

const senses_test_sees = (m: MallMap, target: PlayerState): boolean =>
  sees(m, senses_test_eye(), 0, target, MAP_TEST_OPEN)

function senses_test_radius(p: PlayerState): number {
  const n = noise_of(p, true)
  if (n === null) return 0
  expect(n.pos).toEqual(p.pos)
  return n.radius
}

test('noise_of goes by stance, and is silent standing still', () => {
  const walking = senses_test_player(1, 2)
  const crouching = { ...walking, crouched: true }
  const sprinting = { ...walking, sprinting: true }
  expect(senses_test_radius(crouching)).toBe(2)
  expect(senses_test_radius(walking)).toBe(6)
  expect(senses_test_radius(sprinting)).toBe(14)
  for (const p of [walking, crouching, sprinting]) expect(noise_of(p, false)).toBeNull()
})

test('a walk is heard at 5.9 m in the open and not at 6.1 m', () => {
  const m = senses_test_map([])
  const ear = senses_test_eye()
  expect(hears(m, ear, { pos: at(ear.x, ear.z + 5.9), radius: 6 }, MAP_TEST_OPEN)).toBe(true)
  expect(hears(m, ear, { pos: at(ear.x, ear.z + 6.1), radius: 6 }, MAP_TEST_OPEN)).toBe(false)
})

test('a wall halves how far a noise carries', () => {
  // One wall cell just in front of the ear.
  const m = senses_test_map([{ c: 4, r: 6, kind: '#' }])
  const ear = senses_test_eye()
  expect(hears(m, ear, { pos: at(ear.x, ear.z + 2.9), radius: 6 }, MAP_TEST_OPEN)).toBe(true)
  expect(hears(m, ear, { pos: at(ear.x, ear.z + 3.1), radius: 6 }, MAP_TEST_OPEN)).toBe(false)
})

test('a closed gate muffles a noise', () => {
  const m = senses_test_map([{ c: 4, r: 6, kind: 'G' }])
  const ear = senses_test_eye()
  const n = { pos: at(ear.x, ear.z + 4), radius: 6 }
  expect(hears(m, ear, n, MAP_TEST_OPEN)).toBe(true)
  expect(hears(m, ear, n, MAP_TEST_SHUT)).toBe(false)
})

test('sight reaches 18 m, or 36 m for a lit flashlight', () => {
  const m = senses_test_map([])
  expect(senses_test_sees(m, senses_test_target(17.9, 0))).toBe(true)
  expect(senses_test_sees(m, senses_test_target(18.1, 0))).toBe(false)
  const lit = senses_test_target(35.9, 0)
  expect(senses_test_sees(m, lit)).toBe(false)
  expect(senses_test_sees(m, { ...lit, flashlight: true })).toBe(true)
  expect(senses_test_sees(m, { ...senses_test_target(36.1, 0), flashlight: true })).toBe(false)
})

test('sight is 35 degrees either side, except within 1.5 m', () => {
  const m = senses_test_map([])
  // Faced along +x and -x too, from the middle of the floor.
  const eye = at(20.25, 20.25)
  const seen = (facing: number, x: number, z: number): boolean =>
    sees(m, eye, facing, senses_test_player(x, z), MAP_TEST_OPEN)
  expect(seen(16384, 30.25, 20.25)).toBe(true)
  expect(seen(49152, 30.25, 20.25)).toBe(false)
  expect(seen(49152, 10.25, 20.25)).toBe(true)
  expect(senses_test_sees(m, senses_test_target(10, 34))).toBe(true)
  expect(senses_test_sees(m, senses_test_target(10, 36))).toBe(false)
  // The other side of the axis, seen from the middle.
  expect(seen(0, 20.25 - 7.5, 30.25)).toBe(false)
  expect(seen(0, 20.25 - 6.5, 30.25)).toBe(true)
  // Behind.
  expect(seen(0, 20.25, 20.25 - 1.4)).toBe(true)
  expect(seen(0, 20.25, 20.25 - 1.6)).toBe(false)
  // On the very same spot.
  expect(seen(0, 20.25, 20.25)).toBe(true)
})

test('walls, closed gates and unresolvable positions block sight', () => {
  const m = senses_test_map([{ c: 4, r: 6, kind: '#' }, { c: 8, r: 4, kind: 'G' }])
  expect(senses_test_sees(m, senses_test_target(3, 0))).toBe(false)
  expect(senses_test_sees(m, senses_test_target(1.4, 0))).toBe(false)
  const past_gate = senses_test_player(SENSES_TEST_AT + 3, SENSES_TEST_AT)
  expect(sees(m, senses_test_eye(), 16384, past_gate, MAP_TEST_OPEN)).toBe(true)
  expect(sees(m, senses_test_eye(), 16384, past_gate, MAP_TEST_SHUT)).toBe(false)
  expect(senses_test_sees(m, senses_test_player(NaN, 5))).toBe(false)
  expect(sees(m, at(Infinity, 2.25), 0, senses_test_target(3, 0), MAP_TEST_OPEN)).toBe(false)
})

test('crouching in cover hides beyond 1.5 m, standing in it does not', () => {
  // Cover cells 3 m and 1.4 m ahead of the eye.
  const m = senses_test_map([{ c: 4, r: 10, kind: 'c' }, { c: 4, r: 7, kind: 'c' }])
  const far = senses_test_target(3, 0)
  expect(senses_test_sees(m, far)).toBe(true)
  expect(senses_test_sees(m, { ...far, crouched: true })).toBe(false)
  expect(senses_test_sees(m, { ...far, crouched: true, flashlight: true })).toBe(false)
  expect(senses_test_sees(m, { ...senses_test_target(1.4, 0), crouched: true })).toBe(true)
  // Crouching in the open hides nothing.
  expect(senses_test_sees(m, { ...senses_test_target(5, 0), crouched: true })).toBe(true)
})
