// Where there is old blood in a maze. Pure, and from the map alone: everybody in a round has the same stains, and who
// has fewer has the first of them.
import type { MallMap } from '../sim/map'
import { ROOM_BREAKER, ROOM_LOBBY } from '../sim/map'
import { breakerMounts, FACINGS, type Step } from '../sim/openings'
import type { Vec2 } from '../sim/types'
import { isPillar, type Placement, planShell, rightOf, wallRuns } from './dressingPlan'
import { hash } from './lightPlan'
import { type TileName, TILES } from './stainAtlas'

/** One picture on a wall, or on the floor before it. */
export interface Stain {
  tile: TileName
  /** The middle of it, in sim metres: on the face of the wall, or on the floor. */
  x: number
  z: number
  /** Metres up from the floor to its middle; 0 on the floor. */
  y: number
  /** Which of `FACINGS` its wall looks to. On the floor, the picture's top is toward that wall. */
  facing: number
  floor: boolean
  wide: number
  tall: number
  /** Whether left and right are swapped. */
  mirrored: boolean
  /** 0..1: how much there is of it. */
  strength: number
  /** 0..1: how much it still shines, for being right by a lamp. */
  wet: number
}

/** What happened in one place: one stained wall, or a trail along two. */
export type Spot = Stain[]

/** A stretch of corridor: 4 m from one crossing to the next, 2 m wide. */
const STRETCH_M2 = 8
/** Metres between two of them, and where it is worse. */
const APART = 5
const APART_WORSE = 3.2
const TRAILS_APART = 14
/** The place in the list of each trail that leads round a corner. */
const TRAILS_AT = [0, 7]
/** How far around the room of a breaker, and from the end of a dead end, it is worse, and by how much. */
const NEAR_BREAKER = 3
const DEAD_END = 6
const WORSE = 5
/** Metres of wall that a smear needs: any shorter, and the hand in it would be a child's. */
const SMEAR = 1.62
/** Metres that a stain keeps away from the ends of its wall: the guard on an outer corner covers this much. */
const MARGIN = 0.06
/** Cells that doors, what hangs there, and breaker boxes are given to either side. */
const DOOR_BERTH = 3
const COVER_BERTH = 1
const BREAKER_BERTH = 2
/** What the kit hangs on walls, or has standing out of them. */
const HANGS = /^(wall_panel_a|shutter_|exit_door)/

const OPEN = { gate: true, exit: true }
/** As if all of the kit were there, so that a player without it has the same stains. */
const ON_WALLS = { has: (piece: string) => /^(wall|pillar|shutter|exit)/.test(piece) }

// So that the choices below do not depend on each other.
const enum Roll { Order = 201, Trail, Scene }

/** A row of wall cells that may be stained: from `from` metres along it to `to`, both to the onlooker's right of `at`. */
interface Stretch {
  /** The outer edge of the first cell of the wall. */
  at: Vec2
  facing: number
  along: Step
  from: number
  to: number
  /** Whether each end is an outer corner that nothing is in the way of. */
  corners: [boolean, boolean]
  cells: { c: number; r: number }[]
}

/** How many such stretches there is floor for. */
export const corridorSteps = (map: MallMap): number => {
  let floor = 0
  for (let r = 0; r < map.h; r++) for (let c = 0; c < map.w; c++) if (!map.blocked(c, r, OPEN) && !inLobby(map, c, r)) floor++
  return (floor * map.cell * map.cell) / STRETCH_M2
}

/** Its doorways count as well. */
function inLobby(map: MallMap, c: number, r: number): boolean {
  return map.rooms.some((o) => o.kind === ROOM_LOBBY && c >= o.c - 1 && c <= o.c + o.w && r >= o.r - 1 && r <= o.r + o.h)
}

/** Every stretch of wall with nothing on it or in front of it. */
export function stretches(map: MallMap, hung: readonly Placement[] = planShell(map, ON_WALLS, map.seed)): Stretch[] {
  const { cell } = map
  const faceAt = (c: number, r: number, facing: number) => (r * map.w + c) * 4 + facing
  const taken = new Set<number>()
  for (const m of breakerMounts(map)) {
    if (!m) continue
    const [ac, ar] = rightOf(m.facing)
    for (let i = -BREAKER_BERTH; i <= BREAKER_BERTH; i++) taken.add(faceAt(m.c + ac * i, m.r + ar * i, m.facing))
  }
  for (const p of hung) {
    if (!HANGS.test(p.piece)) continue
    const facing = Math.round(p.rotY / (Math.PI / 2)) % 4
    const [ac, ar] = rightOf(facing)
    const half = p.piece === 'wall_panel_a' ? 1 : 2
    for (let i = -half + 0.5; i < half; i++) taken.add(faceAt(Math.floor(p.x / cell + ac * i), Math.floor(p.z / cell + ar * i), facing))
  }
  const pillars = new Uint8Array(map.w * map.h)
  for (let r = 0; r < map.h - 1; r++) {
    for (let c = 0; c < map.w - 1; c++) if (isPillar(map, c, r)) for (const k of [0, 1, map.w, map.w + 1]) pillars[r * map.w + c + k] = 1
  }
  /** Cells whose walls are left alone, whichever way they look. */
  const kept = new Uint8Array(map.w * map.h)
  const keep = (c0: number, r0: number, c1: number, r1: number) => {
    for (let r = Math.max(r0, 0); r <= Math.min(r1, map.h - 1); r++) kept.fill(1, r * map.w + Math.max(c0, 0), r * map.w + Math.min(c1, map.w - 1) + 1)
  }
  for (const o of map.rooms) if (o.kind === ROOM_LOBBY) keep(o.c - 1, o.r - 1, o.c + o.w, o.r + o.h)
  for (let r = 0; r < map.h; r++) {
    for (let c = 0; c < map.w; c++) {
      const kind = map.kindAt(c, r)
      const berth = kind === 'c' ? COVER_BERTH : kind === 'E' || kind === 'G' ? DOOR_BERTH : -1
      if (berth >= 0) keep(c - berth, r - berth, c + berth, r + berth)
    }
  }

  const out: Stretch[] = []
  for (const run of wallRuns(map, (c, r) => pillars[r * map.w + c] === 1)) {
    const { facing } = run
    const along = rightOf(facing)
    const [dc, dr] = FACINGS[facing]!
    const free = (i: number) => {
      if (i < 0 || i >= run.length) return false
      const [c, r] = [run.c + along[0] * i, run.r + along[1] * i]
      return !taken.has(faceAt(c, r, facing)) && !kept[(r + dr) * map.w + c + dc]
    }
    for (let i = 0; i < run.length; i++) {
      if (!free(i) || free(i - 1)) continue
      let n = 1
      while (free(i + n)) n++
      const outer = (end: number, beyond: number) =>
        (end === 0 || end === run.length - 1) && !map.blocked(run.c + along[0] * beyond, run.r + along[1] * beyond, OPEN)
      out.push({
        // From the middle of the cell to its edge, forward and to the left.
        at: { x: (run.c + along[0] * i + 0.5 + dc / 2 - along[0] / 2) * cell, z: (run.r + along[1] * i + 0.5 + dr / 2 - along[1] / 2) * cell },
        facing, along, from: MARGIN, to: n * cell - MARGIN,
        corners: [i === 0 && outer(0, -1), i + n === run.length && outer(run.length - 1, run.length)],
        cells: Array.from({ length: n }, (_, k) => ({ c: run.c + along[0] * (i + k), r: run.r + along[1] * (i + k) })),
      })
    }
  }
  return out
}

/** The middles of the walls that corridors end at: no wider than the corridor, with walls going off to both sides. */
function deadEnds(map: MallMap): Vec2[] {
  const out: Vec2[] = []
  for (const { c, r, length, facing } of wallRuns(map, () => false)) {
    if (length > 4) continue
    const [[ac, ar], [dc, dr]] = [rightOf(facing), FACINGS[facing]!]
    const closed = [-1, length].every((i) => [1, 2, 3, 4].every((d) => map.kindAt(c + ac * i + dc * d, r + ar * i + dr * d) === '#'))
    if (closed) out.push({ x: (c + 0.5 + (ac * (length - 1)) / 2 + dc / 2) * map.cell, z: (r + 0.5 + (ar * (length - 1)) / 2 + dr / 2) * map.cell })
  }
  return out
}

/** Throws again each time, the same for the same place. */
type Dice = (from?: number, to?: number) => number

/** Whether `p` is in or right outside a room with a breaker. */
export function byBreaker(map: MallMap, p: Vec2): boolean {
  const { cell } = map
  const gap = (v: number, from: number, size: number) => Math.max(from * cell - v, v - (from + size) * cell, 0)
  return map.rooms.some((o) => o.kind === ROOM_BREAKER && Math.hypot(gap(p.x, o.c, o.w), gap(p.z, o.r, o.h)) <= NEAR_BREAKER)
}

/** Everywhere there is blood in a maze, one place for every `every` stretches of corridor. */
export function planStains(map: MallMap, every: number): Spot[] {
  const plan = planning(map, every)
  for (;;) {
    const { done, value } = plan.next()
    if (done) return value
  }
}

/** The same, a part at a time. */
export function* planning(map: MallMap, every: number): Generator<void, Spot[]> {
  const { cell, seed } = map
  const count = Math.round(corridorSteps(map) / every)
  yield
  const hung = planShell(map, ON_WALLS, map.seed)
  yield
  const walls = stretches(map, hung)
  yield
  const ends = deadEnds(map)
  const point = (s: Stretch, t: number, out = 0): Vec2 => {
    const [dc, dr] = FACINGS[s.facing]!
    return { x: s.at.x + s.along[0] * t + dc * out, z: s.at.z + s.along[1] * t + dr * out }
  }
  const diceAt = (what: Roll, { c, r }: { c: number; r: number }, facing: number): Dice => {
    let n = 0
    return (from = 0, to = 1) => from + (to - from) * hash((r * map.w + c) * 4 + facing, what * 1000 + n++, seed)
  }
  const wetAt = (p: Vec2) => {
    const d = Math.min(...map.lights.map((l) => Math.hypot(l.x - p.x, l.z - p.z)))
    return Math.min(Math.max((2.8 - d) / 1.6, 0), 1)
  }

  /** The middle at `t` metres along the wall, `y` up it. Null where that does not fit on the wall. */
  const onWall = (s: Stretch, tile: TileName, t: number, y: number, scale: number, dice: Dice, mirrored = dice() < 0.5): Stain | null => {
    const [wide, tall] = [TILES[tile].wide * scale, TILES[tile].tall * scale]
    if (t - wide / 2 < s.from - 1e-6 || t + wide / 2 > s.to + 1e-6) return null
    const p = point(s, t)
    return { tile, ...p, y, facing: s.facing, floor: false, wide, tall, mirrored, strength: dice(0.82, 1), wet: wetAt(p) }
  }
  /** Before the wall, `out` metres from it to the near edge. Null where there is no floor under all of it. */
  const onFloor = (s: Stretch, tile: TileName, t: number, out: number, scale: number, dice: Dice, mirrored: boolean): Stain | null => {
    const [wide, tall] = [TILES[tile].wide * scale, TILES[tile].tall * scale]
    for (let a = -wide / 2; a < wide / 2 + cell / 2; a += cell / 2) {
      for (let b = out + 0.01; b < out + tall + cell / 2; b += cell / 2) {
        const at = map.cellOf(point(s, t + Math.min(a, wide / 2), Math.min(b, out + tall)))
        if (map.blocked(at.c, at.r, OPEN) || 'cEG'.includes(map.kindAt(at.c, at.r)) || inLobby(map, at.c, at.r)) return null
      }
    }
    const p = point(s, t, out + tall / 2)
    return { tile, ...p, y: 0, facing: s.facing, floor: true, wide, tall, mirrored, strength: dice(0.85, 1), wet: wetAt(p) }
  }
  const real = (list: (Stain | null)[]): Spot => list.filter((s) => s !== null)
  const clampTo = (s: Stretch, t: number, wide: number) => Math.min(Math.max(t, s.from + wide / 2), s.to - wide / 2)

  /** Something at about `t` metres along a wall. */
  const scene = (s: Stretch, t: number, dice: Dice): Spot => {
    const room = s.to - s.from
    const what = dice()
    const place = (tile: TileName, y: number, scale: number, mirrored?: boolean) =>
      onWall(s, tile, clampTo(s, t, TILES[tile].wide * scale), y, scale, dice, mirrored)
    if (what < 0.32) {
      // Hands stay life-size, their tops at about the height of a chest.
      const two = room >= 1.2 && dice() < 0.4
      const first = place(dice() < 0.5 ? 'hand' : 'hands', dice(0.95, 1.2), dice(0.96, 1.04))
      const beside = two && first ? onWall(s, 'hand', clampTo(s, t, first.wide) + (dice() < 0.5 ? -1 : 1) * dice(0.48, 0.6), dice(0.7, 1), 1, dice) : null
      return real([first, beside])
    }
    if (what < 0.54 && room >= SMEAR) {
      const scale = Math.min(dice(0.9, 1.05), room / 1.8)
      const mirrored = dice() < 0.5
      const smear = place(dice() < 0.5 ? 'fingers' : 'shoulder', dice(0.85, 1.25), scale, mirrored)
      return real([smear, dice() < 0.7 ? onFloor(s, 'drops', clampTo(s, t, 1), dice(0.1, 0.3), 1, dice, mirrored) : null])
    }
    if (what < 0.74 && room >= 1.2) return real([place('splatter', dice(1.15, 1.5), Math.min(dice(0.8, 1.1), room / 1.4))])
    if (what < 0.87 || room < 1.1) return real([place(dice() < 0.5 ? 'drips' : 'runs', dice(1, 1.35), dice(0.85, 1.05))])
    // Someone sat there, and it ran down onto the floor.
    const scale = Math.min(dice(0.85, 1.1), room / 1.2)
    const mirrored = dice() < 0.5
    const at = clampTo(s, t, 1.2 * scale)
    const pool = onFloor(s, 'pool', at, 0, scale, dice, mirrored)
    const above = dice() < 0.5 ? place('hand', dice(1.05, 1.2), 1) : null
    return real([onWall(s, 'soaked', at, 0.3 * scale, scale, dice, mirrored), pool, above])
  }

  /** Along one wall to an outer corner, round it, and on. */
  const trail = (a: Stretch, b: Stretch, dice: Dice): Spot => {
    const back = dice() < 0.5
    const y = dice(0.95, 1.15)
    // Whoever it was went from `a` to `b`, to the onlooker's right, or the other way.
    const part = (s: Stretch, tile: TileName, high: number) => {
      const scale = Math.min(1.02, (s.to - s.from) / 1.8)
      const half = (TILES[tile].wide * scale) / 2
      return onWall(s, tile, s === a ? s.to - half : s.from + half, high, scale, dice, back)
    }
    const [from, to] = back ? [b, a] : [a, b]
    const drops = (s: Stretch) => onFloor(s, 'drops', s === a ? s.to - 0.55 : s.from + 0.55, 0.12, 1, dice, back)
    const end = to.to - to.from >= 2.6 ? onWall(to, 'hand', to === a ? to.to - 2.2 : to.from + 2.2, y - 0.25, 1, dice) : null
    return real([part(from, 'shoulder', y), part(to, 'fingers', y - 0.05), drops(from), drops(to), end])
  }

  const middleOf = (s: Spot) => s[0]!
  const far = (list: readonly Spot[], p: Vec2, apart: number) =>
    list.every((s) => s.every((q) => Math.hypot(q.x - p.x, q.z - p.z) >= apart))

  const trails: Spot[] = []
  const bends = walls.flatMap((a) => {
    if (!a.corners[1] || a.to - a.from < SMEAR) return []
    const corner = a.cells.at(-1)!
    const onSide = ([dc, dr]: Step) => dc === a.along[0] && dr === a.along[1]
    const b = walls.find((o) => o.corners[0] && o.to - o.from >= SMEAR && o.cells[0]!.c === corner.c && o.cells[0]!.r === corner.r && onSide(FACINGS[o.facing]!))
    if (!b) return []
    const dice = diceAt(Roll.Trail, corner, a.facing)
    return [{ a, b, dice, order: dice() }]
  })
  for (const { a, b, dice } of bends.sort((p, q) => p.order - q.order)) {
    if (trails.length === TRAILS_AT.length) break
    if (far(trails, point(a, a.to), TRAILS_APART)) trails.push(trail(a, b, dice))
  }

  yield
  // The larger its weight, the sooner a place is likely to come.
  const places = walls.flatMap((s) =>
    s.cells.map((at, i) => {
      const t = (i + 0.5) * cell
      const p = point(s, t, cell / 2)
      // Not through a wall: what is behind it is another corridor.
      const worse = byBreaker(map, p) || ends.some((q) => Math.hypot(p.x - q.x, p.z - q.z) <= DEAD_END && map.lineClear(p, q, OPEN))
      const dice = diceAt(Roll.Scene, at, s.facing)
      return { s, t, dice, apart: worse ? APART_WORSE : APART, order: -Math.log(1 - hash((at.r * map.w + at.c) * 4 + s.facing, Roll.Order, seed)) / (worse ? WORSE : 1) }
    }),
  ).sort((p, q) => p.order - q.order)

  yield
  const out: Spot[] = []
  let next = 0
  while (out.length < count) {
    const due = trails[TRAILS_AT.indexOf(out.length)]
    if (due) {
      out.push(due)
      continue
    }
    const place = places[next++]
    if (!place) break
    const { s, t, dice, apart } = place
    if (!far(out, point(s, t), apart) || !far(trails, point(s, t), apart)) continue
    const made = scene(s, t, dice)
    if (made.length && far(out, middleOf(made), apart) && far(trails, middleOf(made), apart)) out.push(made)
  }
  return out
}
