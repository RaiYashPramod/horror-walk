// The floor map shared with the browser client: `shared/map/*.json`, one character per cell. World x grows with the
// column, z with the row; cell (c, r) is centred on ((c + 0.5) * cell, (r + 0.5) * cell). Everything outside the grid
// is blocked.
import { at, div, f, f32_clamp, f32_hypot, f32_max, f32_min, trap } from './num.ts'

const code = (kind: string): number => kind.charCodeAt(0)

export const WALL = code('#')
export const FLOOR = code('.')
export const COVER = code('c')
export const EXIT = code('E')
export const GATE = code('G')
export const PLAYER = code('P')
export const ENTITY = code('M')
export const LIGHT = code('l')
/** Where to stand to throw the breaker on the wall beside it, and a spot for an item. */
export const BREAKER = code('B')
export const ITEM = code('X')
/** An item spot of the maps made by hand; plain floor to the game. */
export const OLD_ITEM = code('L')
export const OUTSIDE = code(' ')

/** Largest width or height accepted. */
export const MAX_SIDE = 1024
/** How close (metres) a sight line may pass a blocked cell before it counts as touching. */
export const TOUCH = f(0.0001)

/** These are shared, not copied, so nothing may change one in place. */
export interface Vec2 {
  readonly x: number
  readonly z: number
}

export interface Cell {
  readonly c: number
  readonly r: number
}

/** Which of the map's doors are open: `G` cells and `E` cells. */
export interface Doors {
  readonly gate: boolean
  readonly exit: boolean
}

export const ROOM_LOBBY = 0
export const ROOM_BREAKER = 1
export const ROOM_PLAIN = 2

/** The floor of a room, walls excluded, in cells. */
export interface Room {
  id: number
  /** `ROOM_LOBBY`, `ROOM_BREAKER` or `ROOM_PLAIN`. */
  kind: number
  c: number
  r: number
  w: number
  h: number
}

/** Not called `Map`: that name is taken in JavaScript. */
export interface MallMap {
  id: number
  /** Cell side in metres. */
  cell: number
  w: number
  h: number
  /** The map character of each cell, row-major. */
  kinds: Uint8Array
  /** Spawn points are cell centres in row-major order. */
  spawns: Vec2[]
  entity_spawns: Vec2[]
  rooms: Room[]
  /** Where to stand at each breaker, in row-major order. */
  breakers: Vec2[]
  exit_cells: Cell[]
  /** Where the entity wanders to: the items and breakers in row-major order, then the middle of each room. */
  wander: Vec2[]
  /** What `generate_maze` made it from; 0 for a map made by hand. A u64. */
  seed: bigint
}

export type MapFault =
  /** Not JSON, or a field is missing or has the wrong type. */
  | { kind: 'BadJson' }
  /** `w`, `h` or `cell` out of range, the number of rows is not `h`, or a room is off the grid. */
  | { kind: 'BadSize' }
  /** A row whose length is not `w`. */
  | { kind: 'BadRow'; row: number }
  | { kind: 'UnknownCell'; row: number; col: number }

export class MapError extends Error {
  override name = 'MapError'
  readonly fault: MapFault

  constructor(fault: MapFault) {
    super(JSON.stringify(fault))
    this.fault = fault
  }
}

const KNOWN_KINDS = new Set([
  WALL, FLOOR, COVER, EXIT, GATE, PLAYER, OLD_ITEM, ENTITY, LIGHT, OUTSIDE, BREAKER, ITEM,
])

export function known_kind(k: number): boolean {
  return KNOWN_KINDS.has(k)
}

interface RawMap {
  id: number
  cell: number
  w: number
  h: number
  rows: string[]
  seed: bigint
  rooms: Room[]
}

/** Whole numbers come out of `parse_json` as bigints, so that a u64 seed keeps all its digits. */
function raw_int(v: unknown, lo: bigint, hi: bigint): bigint {
  if (typeof v !== 'bigint' || v < lo || v > hi) throw new MapError({ kind: 'BadJson' })
  return v
}

const raw_u8 = (v: unknown): number => Number(raw_int(v, 0n, 0xffn))
const raw_u32 = (v: unknown): number => Number(raw_int(v, 0n, 0xffffffffn))
const raw_i32 = (v: unknown): number => Number(raw_int(v, -0x80000000n, 0x7fffffffn))

function raw_object(v: unknown): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new MapError({ kind: 'BadJson' })
  return v as Record<string, unknown>
}

function raw_array(v: unknown): unknown[] {
  if (!Array.isArray(v)) throw new MapError({ kind: 'BadJson' })
  return v
}

/** A key given twice is taken; the last one counts. */
function parse_json(json: string): unknown {
  const whole = (_key: string, v: unknown, context?: { source?: string }): unknown => {
    const source = context?.source
    return typeof v === 'number' && source !== undefined && /^-?\d+$/.test(source) && source !== '-0' ? BigInt(source) : v
  }
  try {
    return JSON.parse(json, whole)
  } catch {
    throw new MapError({ kind: 'BadJson' })
  }
}

function decode_raw_map(json: string): RawMap {
  const o = raw_object(parse_json(json))
  if (typeof o.cell !== 'number' && typeof o.cell !== 'bigint') throw new MapError({ kind: 'BadJson' })
  const cell = f(Number(o.cell))
  // Too large for an f32.
  if (!Number.isFinite(cell)) throw new MapError({ kind: 'BadJson' })
  return {
    id: raw_u32(o.id),
    cell,
    w: raw_i32(o.w),
    h: raw_i32(o.h),
    rows: raw_array(o.rows).map((row) => {
      if (typeof row !== 'string') throw new MapError({ kind: 'BadJson' })
      return row
    }),
    seed: o.seed === undefined ? 0n : raw_int(o.seed, 0n, 0xffffffffffffffffn),
    rooms: o.rooms === undefined ? [] : raw_array(o.rooms).map((v) => {
      const room = raw_object(v)
      return {
        id: raw_u8(room.id), kind: raw_u8(room.kind),
        c: raw_i32(room.c), r: raw_i32(room.r), w: raw_i32(room.w), h: raw_i32(room.h),
      }
    }),
  }
}

/** Throws a `MapError` for anything that is not a map. */
export function parse_map(json: string): MallMap {
  const { id, cell, w, h, rows, seed, rooms } = decode_raw_map(json)
  if (!Number.isFinite(cell) || cell <= 0 || w < 1 || w > MAX_SIDE || h < 1 || h > MAX_SIDE || rows.length !== h) {
    throw new MapError({ kind: 'BadSize' })
  }
  for (const room of rooms) {
    if (!room_fits(room, w, h)) throw new MapError({ kind: 'BadSize' })
  }
  const kinds = new Uint8Array(w * h)
  for (const [r, row] of rows.entries()) {
    const line = Buffer.from(row, 'utf8')
    if (line.length !== w) throw new MapError({ kind: 'BadRow', row: r })
    for (const [c, kind] of line.entries()) {
      if (!known_kind(kind)) throw new MapError({ kind: 'UnknownCell', row: r, col: c })
      kinds[r * w + c] = kind
    }
  }
  return map_from_cells(id, cell, w, h, kinds, rooms, seed)
}

/** Whether `room` has some floor and all of it is on a grid of `w` x `h` cells. */
export function room_fits(room: Room, w: number, h: number): boolean {
  return room.c >= 0 && room.r >= 0 && room.w >= 1 && room.h >= 1 && room.w <= w && room.h <= h
    && room.c <= w - room.w && room.r <= h - room.h
}

/** The middle of cell (c, r). */
function middle(c: number, r: number, cell: number): Vec2 {
  return { x: f(f(c + 0.5) * cell), z: f(f(r + 0.5) * cell) }
}

/**
 * The map of `w` x `h` cells whose characters are `kinds`, with every list its cells give rise to. Takes over `kinds`
 * and `rooms`.
 */
export function map_from_cells(
  id: number, cell: number, w: number, h: number, kinds: Uint8Array, rooms: Room[], seed: bigint,
): MallMap {
  const spawns: Vec2[] = []
  const entity_spawns: Vec2[] = []
  const breakers: Vec2[] = []
  const exit_cells: Cell[] = []
  const wander: Vec2[] = []
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const kind = at(kinds, r * w + c)
      if (kind === PLAYER) {
        spawns.push(middle(c, r, cell))
      } else if (kind === ENTITY) {
        entity_spawns.push(middle(c, r, cell))
      } else if (kind === BREAKER) {
        const centre = middle(c, r, cell)
        breakers.push(centre)
        wander.push(centre)
      } else if (kind === ITEM) {
        wander.push(middle(c, r, cell))
      } else if (kind === EXIT) {
        exit_cells.push({ c, r })
      }
    }
  }
  for (const room of rooms) {
    const c = room.c + div(room.w, 2)
    const r = room.r + div(room.h, 2)
    // A map made by hand may have anything there.
    const kind = at(kinds, r * w + c)
    if (kind === WALL || kind === OUTSIDE) continue
    wander.push(middle(c, r, cell))
  }
  return { id, cell, w, h, kinds, spawns, entity_spawns, rooms, breakers, exit_cells, wander, seed }
}

/** Grid index along one axis of `n` cells; -1 or `n` for anything off the grid or non-finite. */
export function axis_cell(v: number, cell: number, n: number): number {
  if (!Number.isFinite(v)) return -1
  return f32_clamp(Math.floor(f(v / cell)), -1, n) | 0
}

export function cell_of(m: MallMap, p: Vec2): Cell {
  return { c: axis_cell(p.x, m.cell, m.w), r: axis_cell(p.z, m.cell, m.h) }
}

/** The map character at `c`, `OUTSIDE` when off the grid. */
export function kind_of(m: MallMap, c: Cell): number {
  if (c.c < 0 || c.r < 0 || c.c >= m.w || c.r >= m.h) return OUTSIDE
  // The game's busiest line. `at` is slower: it is shared by arrays of every type.
  return m.kinds[c.r * m.w + c.c] ?? trap('a map with fewer cells than its size')
}

export function blocked(m: MallMap, c: Cell, doors: Doors): boolean {
  const kind = kind_of(m, c)
  return kind === WALL || kind === OUTSIDE || (kind === GATE && !doors.gate) || (kind === EXIT && !doors.exit)
}

export function is_cover(m: MallMap, c: Cell): boolean {
  return kind_of(m, c) === COVER
}

export function is_exit(m: MallMap, c: Cell): boolean {
  return kind_of(m, c) === EXIT
}

/** Whether a circle of `radius` metres at `p` overlaps a blocked cell. Just touching does not. */
export function circle_blocked(m: MallMap, p: Vec2, radius: number, doors: Doors): boolean {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.z) || !Number.isFinite(radius)) return true
  // A centre off the grid has no square of its own to measure against below.
  if (blocked(m, cell_of(m, p), doors)) return true
  const lo = cell_of(m, { x: f(p.x - radius), z: f(p.z - radius) })
  const hi = cell_of(m, { x: f(p.x + radius), z: f(p.z + radius) })
  for (let r = lo.r; r <= hi.r; r++) {
    for (let c = lo.c; c <= hi.c; c++) {
      if (!blocked(m, { c, r }, doors)) continue
      // Offset from `p` to the nearest point of the cell's square.
      const left = f(c * m.cell)
      const top = f(r * m.cell)
      const dx = f(p.x - f32_clamp(p.x, left, f(left + m.cell)))
      const dz = f(p.z - f32_clamp(p.z, top, f(top + m.cell)))
      if (f(f(dx * dx) + f(dz * dz)) < f(radius * radius)) return true
    }
  }
  return false
}

/**
 * Whether the segment from `a` to `b` touches no blocked cell. Walks the grid one column at a time and tests every cell
 * the segment touches in that column, so a line through a corner counts all the cells meeting there.
 */
export function line_clear(m: MallMap, a: Vec2, b: Vec2, doors: Doors): boolean {
  // Both ends on open cells also bounds the walk to the grid.
  if (blocked(m, cell_of(m, a), doors) || blocked(m, cell_of(m, b), doors)) return false
  const dx = f(b.x - a.x)
  const min_x = f32_min(a.x, b.x)
  const max_x = f32_max(a.x, b.x)
  const first = axis_cell(f(min_x - TOUCH), m.cell, m.w)
  const last = axis_cell(f(max_x + TOUCH), m.cell, m.w)
  for (let c = first; c <= last; c++) {
    // The part of the segment within this column, as the z values at its two ends.
    let z0 = a.z
    let z1 = b.z
    if (Math.abs(dx) > TOUCH) {
      const x0 = f32_clamp(f(f(c * m.cell) - TOUCH), min_x, max_x)
      const x1 = f32_clamp(f(f((c + 1) * m.cell) + TOUCH), min_x, max_x)
      z0 = f(a.z + f(f(f(x0 - a.x) / dx) * f(b.z - a.z)))
      z1 = f(a.z + f(f(f(x1 - a.x) / dx) * f(b.z - a.z)))
    }
    const top = axis_cell(f(f32_min(z0, z1) - TOUCH), m.cell, m.h)
    const bottom = axis_cell(f(f32_max(z0, z1) + TOUCH), m.cell, m.h)
    for (let r = top; r <= bottom; r++) {
      if (blocked(m, { c, r }, doors)) return false
    }
  }
  return true
}

export function dist(a: Vec2, b: Vec2): number {
  return f32_hypot(f(a.x - b.x), f(a.z - b.z))
}
