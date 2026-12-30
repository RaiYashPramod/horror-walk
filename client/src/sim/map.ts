// Mirror of server/src/map.ts: same cell kinds, same queries, same f32 maths.
import type { Doors, Vec2 } from './types'

const f = Math.fround

const KINDS = '#.cEGPLMlBX '
const MAX_SIDE = 1024
/** Metres; the server does not send it. */
const CELL = 0.5
/** How close, in metres, a sight line may pass a blocked cell before it counts as touching. */
const TOUCH = f(0.0001)

export const ROOM_LOBBY = 0
/** One with a breaker in it. */
export const ROOM_BREAKER = 1
/** The floor of a room, walls excluded, in cells. `kind` may be one this client does not know. */
export interface Room { id: number; kind: number; c: number; r: number; w: number; h: number }

/** One MapData message. `head` comes with part 0; it is null in the others, and in a part 0 that is too short for it. */
export interface MapDataPart {
  part: number
  parts: number
  head: MapHead | null
  /** Pairs of a count and a cell kind. */
  runs: Uint8Array
}
export interface MapHead {
  /** 64 bits, low half first. */
  seed: readonly [number, number]
  w: number
  h: number
  rooms: Room[]
}

export class MapError extends Error {
  override name = 'MapError'
}

const isSide = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_SIDE

export class MallMap {
  readonly spawns: Vec2[] = []
  readonly entitySpawns: Vec2[] = []
  readonly lights: Vec2[] = []
  /** Where to stand to throw each breaker. The index is the breaker's id: row by row, as the server numbers them. */
  readonly breakers: Vec2[] = []
  readonly exitCells: { c: number; r: number }[] = []

  private constructor(
    /** The low 32 bits of what the maze was made from; 0 for a map made by hand. */
    readonly seed: number,
    readonly cell: number,
    readonly w: number,
    readonly h: number,
    private readonly rows: readonly string[],
    readonly rooms: readonly Room[],
    /** How many cells had a kind that this client does not know. They count as floor. */
    readonly unknownCells = 0,
  ) {
    const points: Record<string, Vec2[]> = {
      P: this.spawns,
      M: this.entitySpawns,
      l: this.lights,
      B: this.breakers,
    }
    rows.forEach((line, r) => {
      for (let c = 0; c < w; c++) {
        const kind = line.charAt(c)
        points[kind]?.push({ x: f(f(c + 0.5) * cell), z: f(f(r + 0.5) * cell) })
        if (kind === 'E') this.exitCells.push({ c, r })
      }
    })
  }

  /** The map that a full set of MapData messages, in order, describes. */
  static fromMapData(parts: readonly MapDataPart[]): MallMap {
    const head = parts[0]?.head
    if (!head) throw new MapError('the first part has no header')
    const { w, h, rooms, seed } = head
    if (!isSide(w) || !isSide(h)) throw new MapError(`${w} × ${h} cells is no size for a map`)
    const size = w * h
    const runs: string[] = []
    let cells = 0
    let unknown = 0
    parts.forEach((p, i) => {
      if (p.part !== i || p.parts !== parts.length) throw new MapError('parts are missing or out of order')
      if (p.runs.length % 2) throw new MapError('half a run')
      for (let at = 0; at < p.runs.length; at += 2) {
        const count = p.runs[at]!
        if (count === 0) throw new MapError('an empty run')
        cells += count
        if (cells > size) throw new MapError(`more than ${size} cells`)
        let kind = String.fromCharCode(p.runs[at + 1]!)
        if (!KINDS.includes(kind)) {
          unknown += count
          kind = '.'
        }
        runs.push(kind.repeat(count))
      }
    })
    if (cells < size) throw new MapError(`${cells} cells, expected ${size}`)
    const all = runs.join('')
    const rows = Array.from({ length: h }, (_, r) => all.slice(r * w, (r + 1) * w))
    return new MallMap(seed[0], CELL, w, h, rows, rooms, unknown)
  }

  /** A map from a file, as in `shared/map/`. */
  static parse(json: unknown): MallMap {
    if (typeof json !== 'object' || json === null) throw new MapError('map is not a JSON object')
    const { seed = 0, cell, w, h, rows, rooms = [] } = json as Record<string, unknown>
    if (typeof seed !== 'number') throw new MapError('map seed is not a number')
    if (!Array.isArray(rooms)) throw new MapError('rooms is not an array')
    if (typeof cell !== 'number' || !Number.isFinite(cell) || cell <= 0) throw new MapError('cell size must be a positive number')
    if (!isSide(w) || !isSide(h)) throw new MapError(`w and h must be whole numbers from 1 to ${MAX_SIDE}`)
    if (!Array.isArray(rows)) throw new MapError('rows is not an array')
    if (rows.length !== h) throw new MapError(`expected ${h} rows, got ${rows.length}`)
    rows.forEach((line: unknown, r) => {
      if (typeof line !== 'string') throw new MapError(`row ${r} is not a string`)
      if (line.length !== w) throw new MapError(`row ${r} is ${line.length} cells wide, expected ${w}`)
      for (let c = 0; c < w; c++) {
        if (!KINDS.includes(line.charAt(c))) throw new MapError(`unknown cell '${line.charAt(c)}' at row ${r}, column ${c}`)
      }
    })
    return new MallMap(seed >>> 0, f(cell), w, h, rows as string[], rooms as Room[])
  }

  /** The map character at column `c`, row `r`; a space (outside) when off the grid. */
  kindAt(c: number, r: number): string {
    if (c < 0 || r < 0 || c >= this.w || r >= this.h) return ' '
    return this.rows[r]!.charAt(c)
  }

  /** The room whose floor `p` is on, or null in a corridor or a doorway. */
  roomAt(p: Vec2): Room | null {
    const { c, r } = this.cellOf(p)
    return this.rooms.find((room) => c >= room.c && c < room.c + room.w && r >= room.r && r < room.r + room.h) ?? null
  }

  /** Off-grid and non-finite positions give a cell index of −1 or `w`/`h`. */
  cellOf(p: Vec2): { c: number; r: number } {
    return { c: this.axisCell(p.x, this.w), r: this.axisCell(p.z, this.h) }
  }

  blocked(c: number, r: number, doors: Doors): boolean {
    const kind = this.kindAt(c, r)
    return kind === '#' || kind === ' ' || (kind === 'G' && !doors.gate) || (kind === 'E' && !doors.exit)
  }

  isCover(c: number, r: number): boolean {
    return this.kindAt(c, r) === 'c'
  }

  isExit(c: number, r: number): boolean {
    return this.kindAt(c, r) === 'E'
  }

  /** Whether a circle of `radius` metres at `p` overlaps a blocked cell. Just touching does not. */
  circleBlocked(p: Vec2, radius: number, doors: Doors): boolean {
    const x = f(p.x)
    const z = f(p.z)
    const rad = f(radius)
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(rad)) return true
    // A centre off the grid has no square of its own to measure against below.
    const at = this.cellOf({ x, z })
    if (this.blocked(at.c, at.r, doors)) return true
    const lo = this.cellOf({ x: f(x - rad), z: f(z - rad) })
    const hi = this.cellOf({ x: f(x + rad), z: f(z + rad) })
    const radSq = f(rad * rad)
    for (let r = lo.r; r <= hi.r; r++) {
      for (let c = lo.c; c <= hi.c; c++) {
        if (!this.blocked(c, r, doors)) continue
        // Offset from `p` to the nearest point of the cell's square.
        const left = f(c * this.cell)
        const top = f(r * this.cell)
        const dx = f(x - clamp(x, left, f(left + this.cell)))
        const dz = f(z - clamp(z, top, f(top + this.cell)))
        if (f(f(dx * dx) + f(dz * dz)) < radSq) return true
      }
    }
    return false
  }

  /**
   * Whether the segment from `a` to `b` touches no blocked cell. Walks the grid one column at a time and tests every
   * cell the segment touches in that column, so a line through a corner counts all the cells meeting there.
   * Only a hint of what the server will say, so not in f32.
   */
  lineClear(a: Vec2, b: Vec2, doors: Doors): boolean {
    const from = this.cellOf(a)
    const to = this.cellOf(b)
    if (this.blocked(from.c, from.r, doors) || this.blocked(to.c, to.r, doors)) return false
    const dx = f(b.x - a.x)
    const dz = f(b.z - a.z)
    const minX = Math.min(a.x, b.x)
    const maxX = Math.max(a.x, b.x)
    const last = this.axisCell(maxX + TOUCH, this.w)
    for (let c = this.axisCell(minX - TOUCH, this.w); c <= last; c++) {
      // The part of the segment within this column, as the z values at its two ends.
      let z0 = a.z
      let z1 = b.z
      if (Math.abs(dx) > TOUCH) {
        const x0 = clamp(c * this.cell - TOUCH, minX, maxX)
        const x1 = clamp((c + 1) * this.cell + TOUCH, minX, maxX)
        z0 = a.z + ((x0 - a.x) / dx) * dz
        z1 = a.z + ((x1 - a.x) / dx) * dz
      }
      const bottom = this.axisCell(Math.max(z0, z1) + TOUCH, this.h)
      for (let r = this.axisCell(Math.min(z0, z1) - TOUCH, this.h); r <= bottom; r++) {
        if (this.blocked(c, r, doors)) return false
      }
    }
    return true
  }

  private axisCell(v: number, n: number): number {
    const u = f(v)
    if (!Number.isFinite(u)) return -1
    return clamp(Math.floor(f(u / this.cell)), -1, n)
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}
