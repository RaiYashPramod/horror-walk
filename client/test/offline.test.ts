import maze from '@shared/map/maze-11.json'
import { describe, expect, it, vi } from 'vitest'
import { easeEye, FixedLoop, flyStep, startingView, yawToward } from '../src/game/offline'
import { MallMap } from '../src/sim/map'
import { nearest, openings } from '../src/sim/openings'

describe('FixedLoop', () => {
  it('runs 30 steps in one second of 16 ms frames', () => {
    const step = vi.fn()
    const loop = new FixedLoop(step, 30)
    let ran = 0
    for (let t = 0; t < 1000; t += 16) ran += loop.advance(t)
    ran += loop.advance(1000)
    expect(ran).toBe(30)
    expect(step).toHaveBeenCalledTimes(30)
  })

  it('runs 5 steps after a 30 s gap and keeps alpha in range', () => {
    const step = vi.fn()
    const loop = new FixedLoop(step, 30)
    loop.advance(0)
    expect(loop.advance(30_000)).toBe(5)
    expect(step).toHaveBeenCalledTimes(5)
    expect(loop.alpha()).toBeGreaterThanOrEqual(0)
    expect(loop.alpha()).toBeLessThanOrEqual(1)
    // The backlog is dropped, not replayed on later frames.
    expect(loop.advance(30_016)).toBeLessThanOrEqual(1)
  })

  it('reports how far the frame is between steps', () => {
    const loop = new FixedLoop(() => {}, 30)
    loop.advance(0)
    loop.advance(50)
    expect(loop.alpha()).toBeCloseTo(0.5, 6)
  })

  it('runs nothing if time goes backwards', () => {
    const loop = new FixedLoop(() => {}, 30)
    loop.advance(1000)
    expect(loop.advance(0)).toBe(0)
    expect(loop.alpha()).toBe(0)
  })
})

describe('easeEye', () => {
  it('takes 150 ms between standing and crouched', () => {
    expect(easeEye(1.65, true, 75)).toBeCloseTo(1.325, 6)
    expect(easeEye(1.65, true, 150)).toBeCloseTo(1.0, 6)
    expect(easeEye(1.0, false, 1000)).toBeCloseTo(1.65, 6)
  })
})

describe('startingView', () => {
  const spawn = { x: 10, z: 20 }

  it('takes metres and degrees', () => {
    expect(startingView('17,20.5,90,-45', spawn)).toEqual({ pos: { x: 17, z: 20.5 }, yaw: 16384, pitch: -8192 })
    expect(startingView('17,20', spawn)).toEqual({ pos: { x: 17, z: 20 }, yaw: null, pitch: 0 })
  })

  it('ignores what is not a number', () => {
    for (const at of [null, '', 'abc', '17', '17,', 'NaN,3', ',3,90', 'Infinity,3']) {
      expect(startingView(at, spawn), String(at)).toEqual({ pos: spawn, yaw: null, pitch: 0 })
    }
    expect(startingView('17,20,east,up', spawn)).toEqual({ pos: { x: 17, z: 20 }, yaw: null, pitch: 0 })
  })
})

describe('yawToward', () => {
  it('uses the protocol angles', () => {
    const o = { x: 0, z: 0 }
    expect(yawToward(o, { x: 0, z: 1 })).toBe(0)
    expect(yawToward(o, { x: 1, z: 0 })).toBe(16384)
    expect(yawToward(o, { x: -1, z: 0 })).toBe(49152)
  })

  it('faces a gate of the lobby from the first spawn', () => {
    const map = MallMap.parse(maze)
    const spawn = map.spawns[0]!
    const gate = nearest(openings(map, 'G'), spawn)!
    const a = (yawToward(spawn, gate.centre) * 2 * Math.PI) / 65536
    const d = Math.hypot(gate.centre.x - spawn.x, gate.centre.z - spawn.z)
    const { c, r } = map.cellOf({ x: spawn.x + Math.sin(a) * d, z: spawn.z + Math.cos(a) * d })
    expect(map.kindAt(c, r)).toBe('G')
  })
})

describe('flyStep', () => {
  const start = { pos: { x: 10, z: 20 }, height: 30 }
  const still = { mx: 0, mz: 0, yaw: 0 }

  it('rises on E and sinks on Q', () => {
    expect(flyStep(start, still, { up: true, down: false }, 2).height).toBe(32)
    expect(flyStep(start, still, { up: false, down: true }, 2).height).toBe(28)
    expect(flyStep(start, still, { up: true, down: true }, 2)).toEqual(start)
  })

  it.each([
    ['forward at yaw 0', { mx: 0, mz: 127, yaw: 0 }, 10, 22],
    ['forward at a quarter turn', { mx: 0, mz: 127, yaw: 16384 }, 12, 20],
    ['strafe right at yaw 0', { mx: 127, mz: 0, yaw: 0 }, 12, 20],
    ['strafe right at a quarter turn', { mx: 127, mz: 0, yaw: 16384 }, 10, 18],
  ])('moves %s', (_, move, x, z) => {
    const { pos, height } = flyStep(start, move, { up: false, down: false }, 2)
    expect(pos.x).toBeCloseTo(x, 6)
    expect(pos.z).toBeCloseTo(z, 6)
    expect(height).toBe(30)
  })
})
