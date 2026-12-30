// 32-bit float arithmetic, which JavaScript does not have. Every f32 is kept as a number that `Math.fround` leaves alone,
// and is rounded after each operation. What makes no sense throws a `Trap`.

export const f = Math.fround

export const F32_PI = f(Math.PI)
export const F32_TAU = f(2 * Math.PI)
export const F32_MAX = 3.4028234663852886e38

/** A `mut` parameter of a type that JavaScript passes by value. */
export interface Ref<T> {
  v: T
}

/** Something that cannot happen has happened: a bug. */
export class Trap extends Error {
  override name = 'Trap'
}

export function trap(why: string): never {
  throw new Trap(why)
}

/** `xs[i]`, which traps out of range. */
export function at<T>(xs: { readonly length: number; readonly [i: number]: T }, i: number): T {
  if (!(i >= 0 && i < xs.length)) trap(`index ${i} out of range for length ${xs.length}`)
  return xs[i] as T
}

/** `xs[i] = v`, which traps out of range. A typed array would drop the write, a plain one would grow. */
export function put<T>(xs: { readonly length: number; [i: number]: T }, i: number, v: T): void {
  if (!(i >= 0 && i < xs.length)) trap(`index ${i} out of range for length ${xs.length}`)
  xs[i] = v
}

/** `a / b` of two whole numbers, truncated. The quotient must fit an i32. */
export function div(a: number, b: number): number {
  if (b === 0) trap('division by zero')
  return (a / b) | 0
}

/** `std.f32.clamp`: a NaN `x` stays, bounds out of order trap. */
export function f32_clamp(x: number, lo: number, hi: number): number {
  if (!(lo <= hi)) trap(`clamp bounds ${lo} and ${hi} are out of order`)
  return x < lo ? lo : x > hi ? hi : x
}

/** `std.f32.min`: a NaN loses to a number, which `Math.min` has the other way round. */
export function f32_min(a: number, b: number): number {
  return Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b)
}

export function f32_max(a: number, b: number): number {
  return Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.max(a, b)
}

/** `std.f32.round`: a tie goes away from zero, where `Math.round` takes it up. */
export function f32_round(x: number): number {
  const w = Math.trunc(x)
  const part = x - w
  return part >= 0.5 ? w + 1 : part <= -0.5 ? w - 1 : w
}

/** An f32 to an integer type: truncated, held to `lo..hi`, NaN -> 0. */
export function f32_to_int(x: number, lo: number, hi: number): number {
  if (Number.isNaN(x)) return 0
  // `+ 0` makes -0 a 0.
  return Math.min(Math.max(Math.trunc(x), lo), hi) + 0
}

const bits = new DataView(new ArrayBuffer(8))

/** `std.f32.hypot`: the f32 nearest to the exact result. */
export function f32_hypot(x: number, y: number): number {
  if (Math.abs(x) === Infinity || Math.abs(y) === Infinity) return Infinity
  // Both squares are exact in an f64; their sum may not be.
  const x2 = x * x
  const y2 = y * y
  const sum = x2 + y2
  const r = Math.sqrt(sum)
  bits.setFloat64(0, r)
  if ((bits.getUint32(4) & 0x1fffffff) !== 0x10000000) return f(r)
  // `r` is halfway between two f32s, and rounding it again could go the wrong way. Its 25 bits have an exact square,
  // so the exact sum, `sum + lost`, tells on which side of `r` the exact root is.
  const y2_kept = sum - x2
  const lost = x2 - (sum - y2_kept) + (y2 - y2_kept)
  const side = sum - r * r + lost
  if (side > 0) return f(r * (1 + Number.EPSILON))
  if (side < 0) return f(r * (1 - Number.EPSILON))
  return f(r)
}

/**
 * An f32 as text, at least from 0.000001 up to 13 digits before the point: the shortest decimal that reads
 * back as the same f32, always with a point.
 */
export function f32_show(x: number): string {
  if (Object.is(x, -0)) return '-0.0'
  let short = x
  for (let digits = 1; digits <= 9; digits++) {
    short = Number(x.toPrecision(digits))
    if (f(short) === x) break
  }
  const text = String(short)
  return /^-?\d+$/.test(text) ? `${text}.0` : text
}
