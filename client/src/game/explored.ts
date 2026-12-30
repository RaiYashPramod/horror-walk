/** Which cells of the maze anybody has laid eyes on. The mini-map shows these and no others. */
import type { MallMap } from '../sim/map'
import type { Doors, Vec2 } from '../sim/types'

/** Metres. */
const SIGHT = 7

export class Explored {
  private map: MallMap
  private marks: Uint8Array
  private order: number[] = []
  private changes = 0
  private exit = false
  /** The first and last column and row with anything seen in it. */
  readonly bounds = { c0: Infinity, r0: Infinity, c1: -1, r1: -1 }

  constructor(map: MallMap) {
    this.map = map
    this.marks = new Uint8Array(map.w * map.h)
  }

  /** Never the same again once anything has changed, not even after `reset`. */
  get version(): number {
    return this.changes
  }

  /** Every cell seen, as `row * w + column`, in the order they were. A new array after `reset`. */
  get cells(): readonly number[] {
    return this.order
  }

  /** Whether anybody has seen the exit, shut or open. */
  get exitSeen(): boolean {
    return this.exit
  }

  has(c: number, r: number): boolean {
    return c >= 0 && r >= 0 && c < this.map.w && r < this.map.h && this.marks[r * this.map.w + c] === 1
  }

  /** Marks the open cells within 7 m of `from` in a clear line. Returns whether any of it was new. */
  see(from: Vec2, doors: Doors): boolean {
    const { map } = this
    const x = from.x / map.cell
    const z = from.z / map.cell
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false
    const reach = SIGHT / map.cell
    const before = this.changes
    for (let r = Math.max(Math.floor(z - reach), 0); r <= Math.min(z + reach, map.h - 1); r++) {
      for (let c = Math.max(Math.floor(x - reach), 0); c <= Math.min(x + reach, map.w - 1); c++) {
        const isExit = map.isExit(c, r)
        if (this.has(c, r) && !(isExit && !this.exit)) continue
        const shut = map.blocked(c, r, doors)
        if (shut && (!isExit || this.exit)) continue
        if (Math.hypot(c + 0.5 - x, r + 0.5 - z) > reach || !this.clear(x, z, c, r, doors)) continue
        if (isExit && !this.exit) {
          this.exit = true
          this.changes++
        }
        if (!shut) this.mark(c, r)
      }
    }
    return this.changes !== before
  }

  reset(map: MallMap): void {
    this.map = map
    this.marks = new Uint8Array(map.w * map.h)
    this.order = []
    this.exit = false
    this.bounds.c0 = this.bounds.r0 = Infinity
    this.bounds.c1 = this.bounds.r1 = -1
    this.changes++
  }

  private mark(c: number, r: number): void {
    const i = r * this.map.w + c
    if (this.marks[i]) return
    this.marks[i] = 1
    this.order.push(i)
    this.changes++
    const { bounds } = this
    bounds.c0 = Math.min(bounds.c0, c)
    bounds.r0 = Math.min(bounds.r0, r)
    bounds.c1 = Math.max(bounds.c1, c)
    bounds.r1 = Math.max(bounds.r1, r)
  }

  /** Walks the grid from (`x`, `z`), in cells, to the middle of cell `c1`, `r1`; neither end can be in the way. */
  private clear(x: number, z: number, c1: number, r1: number, doors: Doors): boolean {
    let c = Math.floor(x)
    let r = Math.floor(z)
    const dx = c1 + 0.5 - x
    const dz = r1 + 0.5 - z
    const stepC = Math.sign(dx)
    const stepR = Math.sign(dz)
    // How far along the line, 0..1, the next column and the next row begin.
    let nextC = dx ? (c + (dx > 0 ? 1 : 0) - x) / dx : Infinity
    let nextR = dz ? (r + (dz > 0 ? 1 : 0) - z) / dz : Infinity
    for (let left = Math.abs(c1 - c) + Math.abs(r1 - r); left > 1; left--) {
      if (nextC < nextR) {
        c += stepC
        nextC += stepC / dx
      } else {
        r += stepR
        nextR += stepR / dz
      }
      if (this.map.blocked(c, r, doors)) return false
    }
    return true
  }
}
