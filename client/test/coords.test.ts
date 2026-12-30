// @vitest-environment jsdom
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopInput } from '../src/input/desktop'
import { aimCamera, toScene } from '../src/render/coords'
import { MallMap } from '../src/sim/map'
import { moveStep } from '../src/sim/move'
import type { PlayerState } from '../src/sim/types'

const forward = (cam: PerspectiveCamera) => new Vector3(0, 0, -1).applyQuaternion(cam.quaternion)
const right = (cam: PerspectiveCamera) => new Vector3(1, 0, 0).applyQuaternion(cam.quaternion)
const close = (v: Vector3, x: number, y: number, z: number) => {
  expect(v.x).toBeCloseTo(x, 6)
  expect(v.y).toBeCloseTo(y, 6)
  expect(v.z).toBeCloseTo(z, 6)
}

import { OPEN } from './fakeNet'

describe('sim to scene mapping', () => {
  it('puts sim (x, z) at scene (x, y, -z)', () => {
    close(toScene({ x: 2, z: 3 }, 1), 2, 1, -3)
  })

  it('looks along scene -z with +x on the right at yaw 0', () => {
    const cam = new PerspectiveCamera()
    aimCamera(cam, 0, 0)
    close(forward(cam), 0, 0, -1)
    close(right(cam), 1, 0, 0)
  })

  it('looks along scene +x at yaw 90°', () => {
    const cam = new PerspectiveCamera()
    aimCamera(cam, 16384, 0)
    close(forward(cam), 1, 0, 0)
  })

  it('looks up for positive pitch', () => {
    const cam = new PerspectiveCamera()
    aimCamera(cam, 0, 8192)
    close(forward(cam), 0, Math.SQRT1_2, -Math.SQRT1_2)
  })
})

describe('walking matches what the camera shows', () => {
  const rows = Array.from({ length: 10 }, (_, r) => (r === 0 || r === 9 ? '#'.repeat(10) : '#........#'))
  const map = MallMap.parse({ id: 1, cell: 0.5, w: 10, h: 10, rows })
  const start: PlayerState = {
    pos: { x: 2.5, z: 2.5 }, yaw: 0, pitch: 0, stamina: 1, winded: false, crouched: false, sprinting: false, flashlight: false,
  }
  let input: DesktopInput | undefined
  afterEach(() => {
    input?.dispose()
    Object.defineProperty(document, 'pointerLockElement', { value: null, configurable: true })
  })

  function walk(code: string) {
    const el = document.createElement('canvas')
    input = new DesktopInput(el)
    Object.defineProperty(document, 'pointerLockElement', { value: el, configurable: true })
    window.dispatchEvent(new KeyboardEvent('keydown', { code }))
    const next = moveStep(start, input.sample(1), map, OPEN)
    const cam = new PerspectiveCamera()
    aimCamera(cam, next.yaw, next.pitch)
    const delta = toScene(next.pos, 0).sub(toScene(start.pos, 0))
    return { next, cam, delta }
  }

  it('strafes toward the right of the screen (sim +x)', () => {
    const { next, cam, delta } = walk('KeyD')
    expect(next.pos.x).toBeGreaterThan(start.pos.x)
    expect(delta.dot(right(cam))).toBeGreaterThan(0)
    expect(delta.dot(forward(cam))).toBeCloseTo(0, 6)
  })

  it('walks forward into the screen (sim +z)', () => {
    const { next, cam, delta } = walk('KeyW')
    expect(next.pos.z).toBeGreaterThan(start.pos.z)
    expect(delta.dot(forward(cam))).toBeGreaterThan(0)
    expect(delta.dot(right(cam))).toBeCloseTo(0, 6)
  })

  it('turns toward the right of the screen when the mouse moves right', () => {
    const el = document.createElement('canvas')
    input = new DesktopInput(el)
    Object.defineProperty(document, 'pointerLockElement', { value: el, configurable: true })
    const cam = new PerspectiveCamera()
    aimCamera(cam, input.sample(1).yaw, 0)
    const wasRight = right(cam)
    document.dispatchEvent(new MouseEvent('mousemove', { movementX: 100 }))
    aimCamera(cam, input.sample(2).yaw, 0)
    expect(forward(cam).dot(wasRight)).toBeGreaterThan(0)
  })
})
