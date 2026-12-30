// 32-bit float arithmetic.
import { expect, test } from 'vitest'
import { Trap, at, f, f32_clamp, f32_hypot, f32_max, f32_min, f32_round, f32_show, put } from '../src/num.ts'

test('hypot rounds once', () => {
  // The root in f64 is a tie between two f32s here, and rounding it again goes the wrong way.
  const x = 16795800
  const y = f(Math.sqrt(f(2 * 16795801 - 1)))
  expect(f(Math.sqrt(x * x + y * y))).not.toBe(f32_hypot(x, y))
  // The exact square of the root, against that of the tie at 16795801.
  const exact = BigInt(x) ** 2n * 2n ** 40n + BigInt(y * 2 ** 20) ** 2n
  expect(f32_hypot(x, y)).toBe(exact > 16795801n ** 2n * 2n ** 40n ? 16795802 : 16795800)
  expect(f32_hypot(NaN, Infinity)).toBe(Infinity)
  expect(f32_hypot(NaN, 1)).toBe(NaN)
})

test('min, max, clamp and round with NaN, ties and negative numbers', () => {
  expect([f32_min(NaN, 1), f32_min(1, NaN), f32_max(NaN, 1), f32_max(1, NaN)]).toEqual([1, 1, 1, 1])
  expect(f32_clamp(NaN, 0, 1)).toBe(NaN)
  expect(() => f32_clamp(0, 1, 0)).toThrow(Trap)
  expect([f32_round(2.5), f32_round(-2.5), f32_round(f(0.49999997))]).toEqual([3, -3, 0])
})

test('an f32 prints as the shortest decimal that reads back as it', () => {
  expect([1, f(0.1), f(1 / 30), f(123456.79), -0].map(f32_show)).toEqual(['1.0', '0.1', '0.033333335', '123456.79', '-0.0'])
})

test('an index out of range throws, to read and to write', () => {
  const bytes = new Uint8Array(2)
  for (const i of [-1, 2, NaN]) {
    expect(() => at(bytes, i)).toThrow(Trap)
    expect(() => put(bytes, i, 1)).toThrow(Trap)
  }
})
