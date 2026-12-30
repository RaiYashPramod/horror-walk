// Reading and writing little-endian bytes.
import { trap } from './num.ts'

/** Reads little-endian fields. Every read gives null, and takes nothing, when too few bytes are left. */
export class Reader {
  private readonly bytes: Uint8Array
  private readonly view: DataView
  private from = 0

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  remaining(): number {
    return this.bytes.length - this.from
  }

  /** Where the next `n` bytes start, or -1. */
  private step(n: number): number {
    if (this.remaining() < n) return -1
    this.from += n
    return this.from - n
  }

  u8(): number | null {
    const i = this.step(1)
    return i < 0 ? null : this.view.getUint8(i)
  }

  u16_le(): number | null {
    const i = this.step(2)
    return i < 0 ? null : this.view.getUint16(i, true)
  }

  u32_le(): number | null {
    const i = this.step(4)
    return i < 0 ? null : this.view.getUint32(i, true)
  }

  u64_le(): bigint | null {
    const i = this.step(8)
    return i < 0 ? null : this.view.getBigUint64(i, true)
  }

  /** The next `n` bytes, as a view of the message. */
  take(n: number): Uint8Array | null {
    const i = this.step(n)
    return i < 0 ? null : this.bytes.subarray(i, i + n)
  }
}

const utf8 = new TextEncoder()

/** A byte buffer that grows. A number that does not fit its field throws a `Trap`. */
export class Bytes {
  private buf = new Uint8Array(64)
  private view = new DataView(this.buf.buffer)
  private used = 0

  len(): number {
    return this.used
  }

  /** The bytes so far, good until the next push. */
  view_of(): Uint8Array {
    return this.buf.subarray(0, this.used)
  }

  /** Makes room for `n` more bytes and returns where they go. May replace `buf` and `view`, so call it first. */
  private grow(n: number): number {
    const start = this.used
    this.used += n
    if (this.used > this.buf.length) {
      const buf = new Uint8Array(Math.max(this.buf.length * 2, this.used))
      buf.set(this.buf)
      this.buf = buf
      this.view = new DataView(buf.buffer)
    }
    return start
  }

  push_byte(v: number): void {
    fits(v, 0, 0xff)
    const i = this.grow(1)
    this.view.setUint8(i, v)
  }

  push_u16_le(v: number): void {
    fits(v, 0, 0xffff)
    const i = this.grow(2)
    this.view.setUint16(i, v, true)
  }

  push_i16_le(v: number): void {
    fits(v, -0x8000, 0x7fff)
    const i = this.grow(2)
    this.view.setInt16(i, v, true)
  }

  push_u32_le(v: number): void {
    fits(v, 0, 0xffffffff)
    const i = this.grow(4)
    this.view.setUint32(i, v, true)
  }

  push_u64_le(v: bigint): void {
    if (v !== BigInt.asUintN(64, v)) trap(`${v} is not a u64`)
    const i = this.grow(8)
    this.view.setBigUint64(i, v, true)
  }

  push_bytes(v: Uint8Array): void {
    const i = this.grow(v.length)
    this.buf.set(v, i)
  }

  push_str(s: string): void {
    this.push_bytes(utf8.encode(s))
  }
}

function fits(v: number, lo: number, hi: number): void {
  if (!Number.isInteger(v) || v < lo || v > hi) trap(`${v} is not a whole number from ${lo} to ${hi}`)
}

/** How many bytes `s` takes in UTF-8. */
export function str_len(s: string): number {
  return Buffer.byteLength(s, 'utf8')
}

// Without `ignoreBOM` a leading byte order mark would be dropped; it is kept.
const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** `std.bytes.to_str`: null when `bytes` are not UTF-8. */
export function to_str(bytes: Uint8Array): string | null {
  try {
    return strict.decode(bytes)
  } catch {
    return null
  }
}
