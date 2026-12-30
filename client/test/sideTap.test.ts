// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onSideTap } from '../src/input/sideTap'

const turn = vi.fn()
let allowed = true
let abort: AbortController
const fire = (type: string, x: number, target: EventTarget = document.body) =>
  target.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: 100, bubbles: true }))
const tap = (x: number, target?: EventTarget) => {
  fire('pointerdown', x, target)
  fire('pointerup', x, target)
}

beforeEach(() => {
  window.innerWidth = 900
  allowed = true
  turn.mockClear()
  abort = new AbortController()
  onSideTap(() => allowed, turn, abort.signal)
})
afterEach(() => abort.abort())

it('turns one way or the other, and not for a tap in the middle or a drag', () => {
  tap(100)
  tap(450)
  tap(800)
  fire('pointerdown', 100)
  fire('pointerup', 200)
  expect(turn.mock.calls).toEqual([[-1], [1]])
})

it('does nothing while the menu is open, wherever the tap is, nor for the tap that opens it', () => {
  allowed = false
  tap(100)
  allowed = true
  fire('pointerdown', 100)
  allowed = false
  fire('pointerup', 100)
  allowed = true
  const button = document.body.appendChild(document.createElement('button'))
  button.dataset.role = 'pause'
  tap(800, button)
  button.remove()
  expect(turn).not.toHaveBeenCalled()
})
