import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { BTN_CROUCH, BTN_FLASH, BTN_SPRINT } from '../src/codec.ts'
import { cell_of, circle_blocked, dist, is_exit } from '../src/map.ts'
import { DT, RADIUS, WALK, WINDED_UNTIL, move_step } from '../src/move.ts'
import { f } from '../src/num.ts'
import { MAP_TEST_OPEN, MAP_TEST_SHUT, at, check, fixture, fresh, hold, pad, shared } from './helpers.ts'
import {
  VECTORS_ALL_OPEN, VECTORS_GATE_OPEN, VECTORS_GATE_SHUT, move_vectors, read_move_vectors, write_move_vectors,
} from './vectors.ts'

/** A millimetre, the parity tolerance. */
const MM = f(0.001)

const near = (got: number, want: number): boolean => Math.abs(f(got - f(want))) <= MM

test('a second of walking forward covers 2.2 m along +z', () => {
  const p = hold(fresh(1.25, 1.25), pad(0, 127, 0), fixture(), MAP_TEST_SHUT, 30)
  expect(p.pos.x).toBe(1.25)
  expect(near(p.pos.z, 3.45)).toBe(true)
  expect(p.sprinting || p.crouched).toBe(false)
})

test('strafing uses mx, and yaw turns the whole frame', () => {
  const m = fixture()
  const right = hold(fresh(1.25, 1.75), pad(127, 0, 0), m, MAP_TEST_SHUT, 30)
  expect(near(right.pos.x, 3.45)).toBe(true)
  expect(near(right.pos.z, 1.75)).toBe(true)
  // Yaw 16384 faces +x.
  const turned = { seq: 0, view_tick: 0, mx: 0, mz: 127, yaw: 16384, pitch: -4096, buttons: BTN_FLASH }
  const p = hold(fresh(1.25, 1.75), turned, m, MAP_TEST_SHUT, 30)
  expect(near(p.pos.x, 3.45)).toBe(true)
  expect(near(p.pos.z, 1.75)).toBe(true)
  expect([p.yaw, p.pitch, p.flashlight]).toEqual([16384, -4096, true])
})

test('diagonal input is no faster than straight', () => {
  const p = hold(fresh(1.25, 1.25), pad(127, 127, 0), fixture(), MAP_TEST_SHUT, 30)
  expect(near(dist(p.pos, at(1.25, 1.25)), 2.2)).toBe(true)
})

test('crouching covers 1.1 m', () => {
  const p = hold(fresh(1.25, 1.25), pad(0, 127, BTN_CROUCH), fixture(), MAP_TEST_SHUT, 30)
  expect(near(p.pos.z, 2.35)).toBe(true)
  expect(p.crouched).toBe(true)
})

test('sprinting covers 4.5 m and costs a sixth of the stamina', () => {
  // Row z = 1.25 is clear all the way; lower down the pillar is in reach.
  const p = hold(fresh(1.25, 1.25), pad(127, 0, BTN_SPRINT), fixture(), MAP_TEST_SHUT, 30)
  expect(near(p.pos.x, 5.75)).toBe(true)
  expect(Math.abs(p.stamina - (1 - 1 / 6))).toBeLessThan(0.0001)
  expect(p.sprinting).toBe(true)
})

test('crouch wins over sprint', () => {
  const p = hold(fresh(1.25, 1.25), pad(0, 127, BTN_SPRINT | BTN_CROUCH), fixture(), MAP_TEST_SHUT, 30)
  expect(near(p.pos.z, 2.35)).toBe(true)
  expect(p.crouched && !p.sprinting).toBe(true)
  expect(p.stamina).toBe(1)
})

test('standing still with sprint held costs nothing', () => {
  const p = move_step(fresh(1.25, 1.25), pad(0, 0, BTN_SPRINT), fixture(), MAP_TEST_SHUT)
  expect(p.sprinting).toBe(false)
  expect(p.stamina).toBe(1)
})

test('six seconds of sprint winds the player until stamina is back to 0.2', () => {
  const m = fixture()
  const run = pad(127, 0, BTN_SPRINT)
  // The position is put back after every step, so no wall gets in the way.
  const back = at(1.25, 1.75)
  let p = fresh(1.25, 1.75)
  for (let i = 0; i < 180; i++) p = { ...move_step(p, run, m, MAP_TEST_SHUT), pos: back }
  // f32 rounding may leave a sliver for one more step.
  expect(p.stamina).toBeLessThan(0.0001)
  p = { ...move_step(p, run, m, MAP_TEST_SHUT), pos: back }
  expect(p.winded).toBe(true)
  let refused = 0
  for (;;) {
    const next = move_step(p, run, m, MAP_TEST_SHUT)
    if (next.sprinting) break
    expect(near(f(next.pos.x - p.pos.x), f(WALK * DT))).toBe(true)
    expect(next.stamina).toBeGreaterThan(p.stamina)
    p = { ...next, pos: back }
    refused += 1
    expect(refused).toBeLessThan(100)
  }
  // Two seconds of filling at a tenth a second, give or take the rounding of one step.
  expect(refused).toBeGreaterThanOrEqual(59)
  expect(refused).toBeLessThanOrEqual(61)
  expect(p.stamina).toBeGreaterThanOrEqual(WINDED_UNTIL)
  expect(p.winded).toBe(false)
})

test('walking into a wall stops at its face', () => {
  const m = fixture()
  let p = fresh(1.25, 1.75)
  for (let i = 0; i < 60; i++) {
    p = move_step(p, pad(-127, 0, 0), m, MAP_TEST_SHUT)
    expect(circle_blocked(m, p.pos, RADIUS, MAP_TEST_SHUT)).toBe(false)
  }
  // The wall's face is at x = 0.5.
  expect(p.pos.x).toBeGreaterThanOrEqual(f(0.5 + RADIUS))
  expect(p.pos.x).toBeLessThanOrEqual(f(f(0.5 + RADIUS) + f(WALK * DT)))
  expect(p.pos.z).toBe(1.75)
})

test('walking diagonally into a wall slides along it', () => {
  const m = fixture()
  const p = hold(fresh(0.81, 1.25), pad(-127, 127, 0), m, MAP_TEST_SHUT, 30)
  expect(p.pos.x).toBeGreaterThanOrEqual(f(0.8))
  expect(p.pos.x).toBeLessThanOrEqual(f(0.81))
  // The z share of the diagonal speed, kept in full.
  expect(near(p.pos.z, 1.25 + 2.2 * 0.70710677)).toBe(true)
  expect(circle_blocked(m, p.pos, RADIUS, MAP_TEST_SHUT)).toBe(false)
})

test('a corner is resolved x first, then z from the new x', () => {
  const p = move_step(fresh(3.75, 1.74), pad(127, 127, 0), fixture(), MAP_TEST_SHUT)
  expect(p.pos.x).toBeGreaterThan(3.75)
  expect(p.pos.z).toBe(f(1.74))
})

test('the gate blocks only while closed', () => {
  const m = fixture()
  const face = f(5 - RADIUS)
  const shut = hold(fresh(6, 4.25), pad(0, 127, 0), m, MAP_TEST_SHUT, 30)
  expect(shut.pos.z).toBeLessThanOrEqual(face)
  expect(shut.pos.z).toBeGreaterThanOrEqual(f(face - f(WALK * DT)))
  const open = hold(fresh(6, 4.25), pad(0, 127, 0), m, MAP_TEST_OPEN, 30)
  expect(near(open.pos.z, 6.45)).toBe(true)
})

test('the exit blocks only while closed', () => {
  const m = fixture()
  const face = f(11 - RADIUS)
  const shut = hold(fresh(10, 6.5), pad(127, 0, 0), m, VECTORS_GATE_OPEN, 30)
  expect(shut.pos.x).toBeLessThanOrEqual(face)
  expect(shut.pos.x).toBeGreaterThanOrEqual(f(face - f(WALK * DT)))
  expect(is_exit(m, cell_of(m, shut.pos))).toBe(false)
  const open = hold(fresh(10, 6.5), pad(127, 0, 0), m, VECTORS_ALL_OPEN, 30)
  expect(is_exit(m, cell_of(m, open.pos))).toBe(true)
})

test('zero input leaves the position bit for bit', () => {
  const m = fixture()
  for (const yaw of [0, 1, 12345, 32768, 65535]) {
    const p = move_step(fresh(1.2345678, 1.7654321), { ...pad(0, 0, BTN_SPRINT), yaw }, m, MAP_TEST_SHUT)
    expect(p.pos).toEqual(at(1.2345678, 1.7654321))
  }
})

test('a random walk never ends a step inside a wall', () => {
  const m = fixture()
  // Park-Miller; the product stays far below 2^53.
  let state = 20261229
  const roll = (n: number): number => {
    state = (state * 48271) % 2147483647
    return state % n
  }
  let p = fresh(1.25, 1.25)
  let inp = pad(0, 127, 0)
  let doors = MAP_TEST_SHUT
  let moved = 0
  let below_gate = 0
  for (let i = 0; i < 10000; i++) {
    if (i % 20 === 0) {
      inp = {
        seq: i, view_tick: i, mx: roll(255) - 127, mz: roll(255) - 127, yaw: roll(65536), pitch: 0, buttons: roll(16),
      }
    }
    // Open for the second half; it is never shut on a player standing in it.
    if (i === 5000) doors = MAP_TEST_OPEN
    const next = move_step(p, inp, m, doors)
    check(!circle_blocked(m, next.pos, RADIUS, doors))
    check(next.stamina >= 0 && next.stamina <= 1)
    if (next.pos.x !== p.pos.x || next.pos.z !== p.pos.z) moved += 1
    if (next.pos.z > 5.5) below_gate += 1
    p = next
  }
  // The walk has to get about for the check to mean anything.
  expect(moved).toBeGreaterThan(5000)
  expect(below_gate).toBeGreaterThan(0)
})

test('emitted vectors replay to their recorded end', () => {
  const m = fixture()
  const text = shared('vectors/move.json')
  // Stale vectors would hand the client the old movement.
  expect(move_vectors(m)).toBe(text)
  const file = read_move_vectors(text)
  expect(file.map).toBe('fixture')
  expect(file.dt).toBe(DT)
  for (const { name, doors, start, inputs, end } of file.cases) {
    let p = start
    for (const inp of inputs) p = move_step(p, inp, m, doors)
    // `toEqual` tells numbers apart by `Object.is`, so this is bit for bit.
    expect(p, name).toEqual(end)
  }
  expect(file.cases.filter((c) => c.inputs.length === 1).length).toBeGreaterThanOrEqual(40)
  expect(file.cases.filter((c) => c.inputs.length === 60).length).toBe(8)
  // Each door is met both open and shut.
  for (const doors of [VECTORS_GATE_SHUT, VECTORS_GATE_OPEN, VECTORS_ALL_OPEN]) {
    expect(file.cases.map((c) => c.doors)).toContainEqual(doors)
  }
})

test('writing the vectors creates the directory and the file', () => {
  const root = mkdtempSync(join(tmpdir(), 'mall-vectors-'))
  try {
    write_move_vectors(join(root, 'out/vectors'))
    expect(readFileSync(join(root, 'out/vectors/move.json'), 'utf8')).toBe(move_vectors(fixture()))
  } finally {
    rmSync(root, { recursive: true })
  }
})

describe('each case of shared/vectors/move.json ends exactly as recorded', () => {
  const m = fixture()
  const { cases } = read_move_vectors(shared('vectors/move.json'))

  test('there are cases', () => {
    expect(cases.length).toBe(58)
  })

  test.each(cases)('$name', ({ doors, start, inputs, end }) => {
    let p = start
    for (const inp of inputs) p = move_step(p, inp, m, doors)
    expect(p).toEqual(end)
  })
})
