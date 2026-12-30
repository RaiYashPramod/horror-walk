import { describe, expect, it } from 'vitest'
import { MallMap } from '../src/sim/map'
import { moveStep } from '../src/sim/move'
import { BTN_CROUCH, BTN_SPRINT, RADIUS, type Input, type PlayerState } from '../src/sim/types'

// A 24 × 24 cell (12 m) room, a wall stub at column 12 and a gate across row 18.
const W = 24
const rows = Array.from({ length: W }, (_, r) =>
  Array.from({ length: W }, (_, c) => {
    if (r === 0 || r === W - 1 || c === 0 || c === W - 1) return '#'
    if (r === 18) return c >= 4 && c < 8 ? 'G' : '#'
    return '.'
  }).join(''),
)
const map = MallMap.parse({ id: 1, cell: 0.5, w: W, h: W, rows })
const SHUT = { gate: false, exit: false }

const EAST = 16384 // yaw facing +x
const state = (x: number, z: number): PlayerState => ({
  pos: { x, z }, yaw: 0, pitch: 0, stamina: 1, winded: false, crouched: false, sprinting: false, flashlight: false,
})
const input = (over: Partial<Input> = {}): Input => ({
  seq: 0, viewTick: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, ...over,
})
function run(p: PlayerState, inp: Input, steps: number, gateOpen = false): PlayerState {
  for (let i = 0; i < steps; i++) {
    const doors = { gate: gateOpen, exit: false }
    p = moveStep(p, inp, map, doors)
    expect(map.circleBlocked(p.pos, RADIUS, doors)).toBe(false)
  }
  return p
}
const travelled = (a: PlayerState, b: PlayerState) => Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z)

describe('moveStep', () => {
  const start = state(3, 2)

  it('walks 2.2 m forward along +z at yaw 0', () => {
    const end = run(start, input({ mz: 127 }), 30)
    expect(end.pos.x).toBeCloseTo(3, 3)
    expect(Math.abs(end.pos.z - 4.2)).toBeLessThan(0.001)
  })

  it('strafes with mx', () => {
    const end = run(start, input({ mx: 127 }), 30)
    expect(end.pos.x).toBeCloseTo(5.2, 3)
    expect(end.pos.z).toBeCloseTo(2, 3)
  })

  it('turns toward +x as yaw increases', () => {
    const end = run(start, input({ mz: 127, yaw: EAST }), 30)
    expect(end.pos.x).toBeCloseTo(5.2, 3)
    expect(end.pos.z).toBeCloseTo(2, 3)
  })

  it('normalises diagonal input', () => {
    expect(travelled(start, run(start, input({ mx: 127, mz: 127 }), 30))).toBeCloseTo(2.2, 3)
  })

  it('copies yaw, pitch and flashlight', () => {
    const end = moveStep(start, input({ yaw: 100, pitch: -200, buttons: 8 }), map, SHUT)
    expect(end).toMatchObject({ yaw: 100, pitch: -200, flashlight: true })
  })

  it('crouches at 1.1 m/s', () => {
    const end = run(start, input({ mz: 127, buttons: BTN_CROUCH }), 30)
    expect(travelled(start, end)).toBeCloseTo(1.1, 3)
    expect(end.crouched).toBe(true)
  })

  it('sprints at 4.5 m/s and drains stamina', () => {
    const end = run(start, input({ mz: 127, buttons: BTN_SPRINT }), 30)
    expect(travelled(start, end)).toBeCloseTo(4.5, 3)
    expect(end.sprinting).toBe(true)
    expect(end.stamina).toBeCloseTo(1 - 1 / 6, 5)
  })

  it('does not sprint while crouched', () => {
    const end = run(start, input({ mz: 127, buttons: BTN_SPRINT | BTN_CROUCH }), 30)
    expect(end.sprinting).toBe(false)
    expect(end.stamina).toBe(1)
    expect(travelled(start, end)).toBeCloseTo(1.1, 3)
  })

  it('does not drain stamina when standing still with sprint held', () => {
    expect(run(start, input({ buttons: BTN_SPRINT }), 10)).toMatchObject({ sprinting: false, stamina: 1 })
  })

  it('winds the player after 6 s of sprint until stamina reaches 0.2', () => {
    const sprint = input({ buttons: BTN_SPRINT, mz: 127 })
    // Keep the player in open floor: only the stamina carries over between steps.
    const step = (p: PlayerState) => moveStep({ ...p, pos: start.pos }, sprint, map, SHUT)
    let p = start
    let steps = 0
    while (!p.winded) {
      p = step(p)
      expect(++steps).toBeLessThanOrEqual(181)
    }
    expect(steps).toBeGreaterThanOrEqual(180)
    expect(p.stamina).toBe(0)

    p = step(p)
    expect(p.sprinting).toBe(false)
    expect(travelled(start, p)).toBeCloseTo(2.2 / 30, 4)

    while (p.winded) {
      expect(p.sprinting).toBe(false)
      p = step(p)
    }
    expect(p.stamina).toBeGreaterThanOrEqual(Math.fround(0.2))
    expect(p.stamina).toBeLessThan(0.21)
    expect(step(p).sprinting).toBe(true)
  })

  it('stops at a wall', () => {
    const end = run(state(3, 2), input({ mz: -127, buttons: BTN_SPRINT }), 60)
    // Wall face at z = 0.5; a blocked axis keeps its old value, so within one step of touching.
    expect(end.pos.z).toBeGreaterThanOrEqual(0.8 - 1e-6)
    expect(end.pos.z).toBeLessThan(0.95)
  })

  it('slides along a wall on diagonal input', () => {
    const end = run(state(3, 1), input({ mx: 127, mz: -127 }), 30)
    expect(end.pos.z).toBeGreaterThanOrEqual(0.8 - 1e-6)
    expect(end.pos.x).toBeCloseTo(3 + 2.2 * Math.SQRT1_2, 3)
  })

  it('is stopped by the closed gate and passes the open one', () => {
    const south = input({ mz: 127 })
    expect(run(state(3, 8), south, 60, false).pos.z).toBeLessThanOrEqual(8.7 + 1e-6)
    expect(run(state(3, 8), south, 60, true).pos.z).toBeGreaterThan(10)
  })

  it('is stopped by the exit until that opens', () => {
    const way = MallMap.parse({ cell: 0.5, w: 6, h: 8, rows: ['######', '#....#', '#....#', '#....#', '#....#', '#....#', '#EEEE#', '######'] })
    const walk = (exit: boolean) => {
      let p = state(1.5, 1)
      for (let i = 0; i < 60; i++) p = moveStep(p, input({ mz: 127 }), way, { gate: true, exit })
      return p.pos.z
    }
    expect(walk(false)).toBeLessThanOrEqual(2.7 + 1e-6)
    expect(walk(true)).toBeGreaterThan(3)
  })

  it('leaves the position identical on zero input', () => {
    const p = state(Math.fround(3.137), Math.fround(2.911))
    expect(moveStep(p, input({ yaw: 12345 }), map, SHUT).pos).toStrictEqual(p.pos)
  })

  it('does not mutate its argument', () => {
    const p = state(3, 2)
    const before = structuredClone(p)
    const next = moveStep(p, input({ mz: 127, buttons: BTN_SPRINT }), map, SHUT)
    expect(p).toEqual(before)
    expect(next).not.toBe(p)
    expect(next.pos).not.toBe(p.pos)
  })

  it('returns f32 values', () => {
    const end = run(start, input({ mx: 50, mz: 90, yaw: 7000, buttons: BTN_SPRINT }), 7)
    for (const v of [end.pos.x, end.pos.z, end.stamina]) expect(Math.fround(v)).toBe(v)
  })
})
