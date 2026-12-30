// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bloodMask, LensCanvas, MASK_H, MASK_W, thicknessAt } from '../src/render/blood'
import { setVignette } from '../src/ui/overlay'

/** The share of the lens that one cannot see through, of all of it or of the texels that `of` picks. */
const covered = (mask: Uint8Array, splat: number, run: number, of: (k: number) => boolean = () => true) => {
  let n = 0
  for (let k = 0; k < mask.length; k += 4) if (of(k) && thicknessAt(mask, k, splat, run) > 0.25) n++
  return n / (MASK_W * MASK_H)
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('bloodMask', () => {
  it('is the same for a seed and another for the next', () => {
    expect(bloodMask(3, 16 / 9)).toEqual(bloodMask(3, 16 / 9))
    expect(bloodMask(3, 16 / 9)).not.toEqual(bloodMask(4, 16 / 9))
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('covers part of the lens and leaves most of it clear, and runs down it (seed %d)', (seed) => {
    const mask = bloodMask(seed, 16 / 9)
    const times = [0, 0.25, 0.5, 0.75, 1]
    expect(covered(mask, 1, 0)).toBeGreaterThan(0.02)
    expect(covered(mask, 1, 1)).toBeLessThan(0.45)
    // Clear of every drop, only what runs down can cover it; and what has drained is seen through again.
    const below = times.map((run) => covered(mask, 1, run, (k) => mask[k] === 0))
    const drained = times.map((run) => covered(mask, 1, run, (k) => mask[k]! > 0 && mask[k + 1] === 0 && mask[k + 3]! > 0))
    expect(below[0]).toBe(0)
    for (let i = 1; i < times.length; i++) {
      expect(below[i]!).toBeGreaterThan(below[i - 1]!)
      expect(drained[i]!).toBeLessThan(drained[i - 1]!)
    }
    expect(covered(mask, 0, 1)).toBe(0)
  })
})

describe('LensCanvas', () => {
  it('is drawn when it changes, not every frame, and lets every touch through', () => {
    const putImageData = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData,
    } as never)
    const lens = new LensCanvas()
    lens.grow(1)
    expect(document.getElementById('lens-blood')).toBeNull()
    for (let i = 0; i <= 200; i++) lens.show(1, i / 200)
    expect(putImageData.mock.calls.length).toBe(15)
    for (let i = 0; i < 100; i++) lens.show(1, 1)
    expect(lens.draws).toBe(15)
    const { style } = document.getElementById('lens-blood')!
    expect(style.pointerEvents).toBe('none')
    // Below the touch controls (5), the black (8) and the words (9).
    expect(Number(style.zIndex)).toBeLessThan(5)
    lens.show(0, 0)
    expect(document.getElementById('lens-blood')).toBeNull()
    lens.show(1, 0)
    expect(document.getElementById('lens-blood')).not.toBeNull()
    lens.dispose()
    expect(document.getElementById('lens-blood')).toBeNull()
  })
})

describe('setVignette', () => {
  it('is there once while asked for, and gone at 0', () => {
    setVignette(0.4)
    setVignette(3)
    expect(document.querySelectorAll('#red-edge')).toHaveLength(1)
    expect(document.getElementById('red-edge')!.style.opacity).toBe('1')
    expect(document.getElementById('red-edge')!.style.pointerEvents).toBe('none')
    setVignette(0)
    expect(document.getElementById('red-edge')).toBeNull()
  })
})
