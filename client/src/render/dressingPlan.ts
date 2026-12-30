// Which modelled piece goes where. Pure: everything here follows from the map and a seed, and none of it changes what
// is solid. `dressing.ts` puts the result into the scene.
import type { MallMap } from '../sim/map'
import { breakerMounts, FACINGS, type Opening, openings, type Step } from '../sim/openings'
import type { AssetLibrary, PiecePose } from './assets'
import { hash, planLights, works } from './lightPlan'
import { regionColumns, regionOf } from './regions'

/** In sim coordinates, as `PiecePose`. */
export interface Placement {
  piece: string
  x: number
  z: number
  rotY: number
}

/** All the planner has to know about a library. */
export type Pieces = Pick<AssetLibrary, 'has'>

const QUARTER = Math.PI / 2
/** Which cells are floor at any time, whatever the doors do. */
const OPEN = { gate: true, exit: true }

/**
 * How a part of the maze is finished. `share` is how much of it has the worn piece rather than the sound one, away from
 * holes in the ceiling; under those it is mostly worn everywhere.
 */
interface Finish {
  walls: { sound: string; worn: string; share: number; /** Now and then, where nothing hangs before it. */ odd?: string }
  floor: { sound: string; worn: string; share: number }
  boards: { sound: string; worn: string; share: number }
  /** A piece without its boards, and the share of the ceiling that is like that. It is uneven within a region. */
  hole: string
  holes: number
}

const BOARDS = { sound: 'ceiling_tile_a', worn: 'ceiling_tile_b' }
/** Tiles to above head height over a chequered floor. No corridor has that floor: it says that this is a room. */
export const ROOM: Finish = {
  walls: { sound: 'wall_panel_d', worn: 'wall_panel_e', share: 0.1 },
  floor: { sound: 'floor_tile_d', worn: 'floor_tile_d', share: 0 },
  boards: { ...BOARDS, share: 0.08 }, hole: 'ceiling_tile_missing', holes: 0.04,
}
/** What players can tell each other: the clean bit, the cracked bit, the wet bit, the tiled bit, the bare bit. */
export const FINISHES: Record<string, Finish> = {
  clean: {
    walls: { sound: 'wall_panel_b', worn: 'wall_panel_c', share: 0.05, odd: 'wall_panel_a' },
    floor: { sound: 'floor_tile_a', worn: 'floor_tile_c', share: 0.02 },
    boards: { ...BOARDS, share: 0.06 }, hole: 'ceiling_tile_hanging', holes: 0.04,
  },
  cracked: {
    walls: { sound: 'wall_panel_b', worn: 'wall_panel_c', share: 0.65 },
    floor: { sound: 'floor_tile_a', worn: 'floor_tile_b', share: 0.7 },
    boards: { ...BOARDS, share: 0.4 }, hole: 'ceiling_tile_hanging', holes: 0.1,
  },
  wet: {
    walls: { sound: 'wall_panel_b', worn: 'wall_panel_c', share: 0.85 },
    floor: { sound: 'floor_tile_a', worn: 'floor_tile_c', share: 0.5 },
    boards: { ...BOARDS, share: 0.7 }, hole: 'ceiling_tile_missing', holes: 0.28,
  },
  service: {
    walls: { sound: 'wall_panel_d', worn: 'wall_panel_e', share: 0.55 },
    floor: { sound: 'floor_tarmac', worn: 'floor_tarmac', share: 0 },
    boards: { ...BOARDS, share: 0.5 }, hole: 'ceiling_tile_missing', holes: 0.16,
  },
  bare: {
    walls: { sound: 'wall_outer_a', worn: 'wall_outer_a', share: 0 },
    floor: { sound: 'floor_tarmac', worn: 'floor_tarmac', share: 0 },
    boards: { ...BOARDS, share: 0.3 }, hole: 'ceiling_tile_missing', holes: 0.5,
  },
}

/** The finish of every region, by its id: no two that share a side have the same. */
export function planFinishes(map: MallMap, seed: number): string[] {
  const across = regionColumns(map)
  const names = Object.keys(FINISHES)
  const out: string[] = []
  for (let id = 0; id <= regionOf(map, map.w - 1, map.h - 1); id++) {
    const left = id % across ? out[id - 1] : undefined
    const free = names.filter((name) => name !== left && name !== out[id - across])
    out.push(free[Math.floor(hash(id, Roll.Finish, seed) * free.length)]!)
  }
  return out
}

const used = (part: (f: Finish) => (string | undefined)[]) =>
  [...new Set([ROOM, ...Object.values(FINISHES)].flatMap(part))].filter((name) => name !== undefined)

/** What has to be there for a part of the grey-box mall, by its name in `mallMesh.ts`, to be replaced. */
export const REPLACES: Record<string, string[]> = {
  walls: [...used((f) => [f.walls.sound, f.walls.worn, f.walls.odd]), 'wall_panel_half_a', 'wall_corner', 'pillar'],
  floor: [...used((f) => [f.floor.sound, f.floor.worn]), 'floor_tile_half_a'],
  ceiling: [...used((f) => [f.boards.sound, f.boards.worn, f.hole]), 'ceiling_tile_half_a'],
}
export const DOOR = 'gate_shutter'
const WAY_OUT = 'exit_door'
export const FIXTURES = ['tube_fixture', 'tube_fixture_dead']
/** With and without power. */
export const SIGNS = ['exit_sign', 'exit_sign_dead'] as const
export const COVERS = ['cover_strips', 'cover_sheet'] as const
export const BREAKERS = ['breaker_box_on', 'breaker_box'] as const
export const hasAll = (lib: Pieces, names: readonly string[]) => names.every((name) => lib.has(name))

/** Cells across the patches in which holes in the ceiling come. */
const PATCH = 10
/** How far water spreads from a hole in the ceiling, in cells. */
const DAMP_REACH = 2

// So that the choices below do not depend on each other.
const enum Roll { Patch = 11, Hole, Board, Floor, Wall, Turn, Shutter, HalfShut, Finish, Cover }

interface Square { c: number; r: number; cells: 1 | 2; x: number; z: number }

/** Covers the wanted cells with squares of 2 × 2 cells, and with single cells where those do not fit. */
function squares(map: MallMap, wanted: (c: number, r: number) => boolean): Square[] {
  const taken = new Uint8Array(map.w * map.h)
  const open = (c: number, r: number) => c < map.w && r < map.h && !taken[r * map.w + c] && wanted(c, r)
  const out: Square[] = []
  for (let r = 0; r < map.h; r++) {
    for (let c = 0; c < map.w; c++) {
      if (!open(c, r)) continue
      const cells = open(c + 1, r) && open(c, r + 1) && open(c + 1, r + 1) ? 2 : 1
      for (let i = 0; i < cells; i++) for (let j = 0; j < cells; j++) taken[(r + j) * map.w + c + i] = 1
      out.push({ c, r, cells, x: (c + cells / 2) * map.cell, z: (r + cells / 2) * map.cell })
    }
  }
  return out
}

/** A straight row of wall cells that all show a face to the same side. */
export interface Run { c: number; r: number; length: number; facing: number }

/** The step to the right for someone who looks at a front with this facing. */
export const rightOf = (facing: number): Step => [-FACINGS[facing]![1], FACINGS[facing]![0]]

/** `lightSeed` is that of `MallLights`, and decides which fixtures are dead. */
export function planFixtures(map: MallMap, lib: Pieces, lightSeed: number): Placement[] {
  if (!hasAll(lib, FIXTURES)) return []
  return planLights(map, lightSeed).map((f) => ({ piece: FIXTURES[works(f) ? 0 : 1]!, x: f.at.x, z: f.at.z, rotY: 0 }))
}

/** By breaker id: the box on the wall behind the cell to throw it from. Null where there is no wall. */
export function planBreakers(map: MallMap): (PiecePose | null)[] {
  return breakerMounts(map).map((m) => m && { x: (m.c + 0.5) * map.cell, z: (m.r + 0.5) * map.cell, rotY: m.facing * QUARTER })
}

/** What hangs in every cell that one can hide in, with the wall at its back. A stretch of them has all the same. */
export function planCover(map: MallMap, seed: number): Placement[] {
  const out: Placement[] = []
  const wall = (c: number, r: number) => map.kindAt(c, r) === '#'
  for (let r = 0; r < map.h; r++) {
    for (let c = 0; c < map.w; c++) {
      if (!map.isCover(c, r)) continue
      const beside = (facing: number, side: 1 | -1) => {
        const [ac, ar] = rightOf(facing)
        return map.isCover(c + ac * side, r + ar * side)
      }
      // In a corner there are two walls; it is the one that the stretch runs along.
      const backed = [0, 1, 2, 3].filter((facing) => wall(c - FACINGS[facing]![0], r - FACINGS[facing]![1]))
      const facing = backed.find((f) => beside(f, 1) || beside(f, -1)) ?? backed[0] ?? 0
      const [ac, ar] = rightOf(facing)
      let i = 0
      while (map.isCover(c - ac * (i + 1), r - ar * (i + 1))) i++
      const kind = hash((r - ar * i) * map.w + c - ac * i, Roll.Cover, seed)
      out.push({ piece: COVERS[kind < 0.5 ? 0 : 1], x: (c + 0.5) * map.cell, z: (r + 0.5) * map.cell, rotY: facing * QUARTER })
    }
  }
  return out
}

/** The sign, which hangs before the door to be seen while that is shut, and the way out, which is behind it. */
export function planExit(map: MallMap, lib: Pieces): Placement[] {
  const out: Placement[] = []
  for (const { c, r, length, along, facing } of openings(map, 'E')) {
    const [dc, dr] = FACINGS[facing]!
    const middle = (piece: string, cells: number, back: number) => {
      const i = Math.floor((length - cells) / 2)
      if (i < 0 || !lib.has(piece)) return
      const at = (start: number, step: number, away: number) => (start + 0.5 + step * (i + (cells - 1) / 2) - away * back) * map.cell
      out.push({ piece, x: at(c, along[0], dc), z: at(r, along[1], dr), rotY: facing * QUARTER })
    }
    if (hasAll(lib, SIGNS)) middle(SIGNS[0], 2, 0)
    const backed = Array.from({ length }, (_, i) => map.kindAt(c + along[0] * i - dc, r + along[1] * i - dr) === '#').every(Boolean)
    if (backed) middle(WAY_OUT, 4, 1)
  }
  return out
}

/** Everything but the light fixtures, the doors, the breakers, the cover and what `planExit` gives. */
export function planShell(map: MallMap, lib: Pieces, seed: number): Placement[] {
  const { cell } = map
  const walkable = (c: number, r: number) => !map.blocked(c, r, OPEN)
  const solid = (c: number, r: number) => map.kindAt(c, r) === '#'
  const roll = (what: Roll, c: number, r: number) => hash(r * map.w + c, what, seed)
  const out: Placement[] = []
  const put = (piece: string, x: number, z: number, quarters = 0) => out.push({ piece, x, z, rotY: quarters * QUARTER })
  const turned = (piece: string, { c, r, x, z }: Square) => put(piece, x, z, Math.floor(roll(Roll.Turn, c, r) * 4))
  /** Something `length` cells long that starts at a cell and goes on along `along`. */
  const putAlong = (piece: string, c: number, r: number, along: Step, length: number, facing: number) =>
    put(piece, (c + 0.5 + (along[0] * (length - 1)) / 2) * cell, (r + 0.5 + (along[1] * (length - 1)) / 2) * cell, facing)

  const finishes = planFinishes(map, seed).map((name) => FINISHES[name]!)
  const inRoom = new Uint8Array(map.w * map.h)
  for (const { c, r, w, h } of map.rooms) {
    // Their walls and doorways are theirs, too.
    for (let j = r - 1; j <= r + h; j++) for (let i = c - 1; i <= c + w; i++) if (i >= 0 && j >= 0 && i < map.w && j < map.h) inRoom[j * map.w + i] = 1
  }
  const finishAt = (c: number, r: number): Finish => (inRoom[r * map.w + c] ? ROOM : finishes[regionOf(map, c, r)]!)

  // Holes in the ceiling come first: what is under them is wet. That holds even if the ceiling itself has no model.
  const indoors = squares(map, walkable)
  // A fixture hangs from the boards of three cells.
  const held = new Uint8Array(map.w * map.h)
  for (const { c, r } of map.lights.map(map.cellOf, map)) for (const i of [-1, 0, 1]) held[r * map.w + c + i] = 1
  const holes = indoors.filter(({ c, r, cells }) => {
    if (cells === 1 || [0, 1].some((j) => held[(r + j) * map.w + c] || held[(r + j) * map.w + c + 1])) return false
    const patch = hash(Math.floor(c / PATCH), Math.floor(r / PATCH) + 100 * Roll.Patch, seed)
    return roll(Roll.Hole, c, r) < 2 * finishAt(c, r).holes * patch
  })
  const gone = new Set(holes)
  const wet = new Uint8Array(map.w * map.h)
  for (const h of holes) {
    for (let r = Math.max(h.r - DAMP_REACH, 0); r < Math.min(h.r + 2 + DAMP_REACH, map.h); r++) {
      for (let c = Math.max(h.c - DAMP_REACH, 0); c < Math.min(h.c + 2 + DAMP_REACH, map.w); c++) wet[r * map.w + c] = 1
    }
  }
  const pick = (part: { sound: string; worn: string; share: number }, v: number, c: number, r: number) =>
    part.sound !== part.worn && v < Math.max(part.share, wet[r * map.w + c] ? 0.55 : 0) ? part.worn : part.sound

  if (hasAll(lib, REPLACES.ceiling!)) {
    for (const s of indoors) {
      const finish = finishAt(s.c, s.r)
      if (s.cells === 1) turned('ceiling_tile_half_a', s)
      else if (gone.has(s)) turned(finish.hole, s)
      else turned(pick(finish.boards, roll(Roll.Board, s.c, s.r), s.c, s.r), s)
    }
  }
  if (hasAll(lib, REPLACES.floor!)) {
    for (const s of indoors) {
      if (s.cells === 1) turned('floor_tile_half_a', s)
      else turned(pick(finishAt(s.c, s.r).floor, roll(Roll.Floor, s.c, s.r), s.c, s.r), s)
    }
  }
  const pillars = squares(map, solid).filter(({ c, r }) => isPillar(map, c, r))
  const inPillar = (c: number, r: number) => pillars.some((p) => c >= p.c && c <= p.c + 1 && r >= p.r && r <= p.r + 1)
  const runs = wallRuns(map, inPillar)

  /** Wall faces, as `faceAt` numbers them, that something flat hangs on. */
  const covered = new Set<number>()
  const faceAt = (c: number, r: number, facing: number) => (r * map.w + c) * 4 + facing
  const hang = (piece: string, c: number, r: number, length: number, facing: number) => {
    const along = rightOf(facing)
    putAlong(piece, c, r, along, length, facing)
    for (let i = 0; i < length; i++) covered.add(faceAt(c + along[0] * i, r + along[1] * i, facing))
  }

  for (const m of breakerMounts(map)) {
    // It is a little wider than its cell.
    if (m) for (const i of [-1, 0, 1]) covered.add(faceAt(m.c + rightOf(m.facing)[0] * i, m.r + rightOf(m.facing)[1] * i, m.facing))
  }

  if (hasAll(lib, ['shutter_closed', 'shutter_half'])) {
    for (const { c, r, length, facing } of runs) {
      const along = rightOf(facing)
      for (let i = 2; i + 6 <= length; i += 7) {
        const [sc, sr] = [c + along[0] * i, r + along[1] * i]
        // Looked at from both sides too, or the back wall of a shop would pass, seen through its front.
        const hall = [-3, 1, 5].every((side) => facesHall(map, sc + along[0] * side, sr + along[1] * side, facing))
        if (!hall || roll(Roll.Shutter, sc, sr) > 0.6) continue
        hang(roll(Roll.HalfShut, sc, sr) < 0.3 ? 'shutter_half' : 'shutter_closed', sc, sr, 4, facing)
      }
    }
  }

  // Nothing may stick out behind the way out, where there is one.
  for (const p of planExit(map, lib).filter(({ piece }) => piece === WAY_OUT)) {
    const facing = Math.round(p.rotY / QUARTER)
    const along = rightOf(facing)
    for (const i of [-1.5, -0.5, 0.5, 1.5]) covered.add(faceAt(Math.floor(p.x / cell + along[0] * i), Math.floor(p.z / cell + along[1] * i), facing))
  }

  if (hasAll(lib, REPLACES.walls!)) {
    for (const pillar of pillars) turned('pillar', pillar)
    for (const { c, r, length, facing } of runs) {
      const along = rightOf(facing)
      for (let i = 0; i < length; i += 2) {
        const [pc, pr] = [c + along[0] * i, r + along[1] * i]
        const whole = i + 1 < length
        const v = roll(Roll.Wall, pc, pr * 4 + facing)
        const { walls } = finishAt(pc, pr)
        // The conduit on the odd one would come through whatever hangs in front of it.
        const free = ![0, 1].some((j) => covered.has(faceAt(pc + along[0] * j, pr + along[1] * j, facing)))
        const panel = walls.odd && v > 0.93 && free ? walls.odd : pick(walls, v, pc, pr)
        putAlong(whole ? panel : 'wall_panel_half_a', pc, pr, along, whole ? 2 : 1, facing)
      }
    }
    // The guard sits on the corner between a front and what is to the left of someone who looks at it.
    for (let r = 0; r < map.h; r++) {
      for (let c = 0; c < map.w; c++) {
        if (!solid(c, r) || inPillar(c, r)) continue
        FACINGS.forEach(([dc, dr], facing) => {
          const [sc, sr] = [dr, -dc]
          const free = walkable(c + dc, r + dr) && walkable(c + sc, r + sr) && walkable(c + dc + sc, r + dr + sr)
          if (free) put('wall_corner', (c + 0.5) * cell, (r + 0.5) * cell, facing)
        })
      }
    }
  }

  if (hasAll(lib, ['shopfront_frame', 'shopfront_frame_half'])) {
    const framed = [...shopfronts(map), ...[...openings(map, 'G'), ...openings(map, 'E')].filter(fitsShutter)]
    for (const { c, r, length, along } of framed) {
      for (let i = 0; i < length; ) {
        const size = length - i >= 4 ? 4 : 1
        const at: Step = [c + along[0] * i, r + along[1] * i]
        putAlong(size === 4 ? 'shopfront_frame' : 'shopfront_frame_half', ...at, along, size, along[1] ? 1 : 0)
        i += size
      }
    }
  }

  return out
}

const fitsShutter = (o: Opening) => o.length === 4

/** The shutters of the gates or of the exit, facing whoever comes to them. None if one of the doorways needs another size. */
export function planDoors(map: MallMap, lib: Pieces, kind: 'G' | 'E'): Placement[] {
  const all = openings(map, kind)
  if (!lib.has(DOOR) || !all.every(fitsShutter)) return []
  return all.map(({ centre, facing }) => ({ piece: DOOR, ...centre, rotY: facing * QUARTER }))
}

/** Whether a block of 2 × 2 solid cells starts here with nothing solid around it. */
export function isPillar(map: MallMap, c: number, r: number): boolean {
  for (let j = -1; j <= 2; j++) {
    for (let i = -1; i <= 2; i++) {
      const inside = i >= 0 && i < 2 && j >= 0 && j < 2
      if (inside ? map.kindAt(c + i, r + j) !== '#' : map.blocked(c + i, r + j, OPEN)) return false
    }
  }
  return true
}

/** Every wall face that borders a walkable cell, in rows that start at the onlooker's left. */
export function wallRuns(map: MallMap, skip: (c: number, r: number) => boolean): Run[] {
  const runs: Run[] = []
  FACINGS.forEach(([dc, dr], facing) => {
    const [ac, ar] = rightOf(facing)
    const shows = (c: number, r: number) => map.kindAt(c, r) === '#' && !skip(c, r) && !map.blocked(c + dc, r + dr, OPEN)
    for (let r = 0; r < map.h; r++) {
      for (let c = 0; c < map.w; c++) {
        const goesOn = (i: number) => shows(c + ac * i, r + ar * i)
        if (!shows(c, r) || goesOn(-1)) continue
        let length = 1
        while (goesOn(length)) length++
        runs.push({ c, r, length, facing })
      }
    }
  })
  return runs
}

/** Metres of open floor, with no exit, that make a hall: no shop is as deep. */
const HALL_DEPTH = 14
const SHUT = { gate: false, exit: false }

function facesHall(map: MallMap, c: number, r: number, facing: number): boolean {
  const [dc, dr] = FACINGS[facing]!
  for (let i = 1; i * map.cell <= HALL_DEPTH; i++) {
    if (map.blocked(c + dc * i, r + dr * i, SHUT) || map.isExit(c + dc * i, r + dr * i)) return false
  }
  return true
}

/** Openings of 2.5 to 5 m in a long straight wall. */
function shopfronts(map: MallMap): { c: number; r: number; length: number; along: Step }[] {
  // The security desk is 4 cells long, the shortest wall beside a shopfront 5.
  const FLANK = 5
  const out: ReturnType<typeof shopfronts> = []
  for (const along of [[1, 0], [0, 1]] as const) {
    const wall = (c: number, r: number, i: number) => map.kindAt(c + along[0] * i, r + along[1] * i) === '#'
    const flanked = (c: number, r: number, step: number) => {
      for (let i = 0; i < FLANK; i++) if (!wall(c, r, i * step)) return false
      return true
    }
    for (let r = 0; r < map.h; r++) {
      for (let c = 0; c < map.w; c++) {
        if (map.blocked(c, r, OPEN) || !flanked(c - along[0], r - along[1], -1)) continue
        let length = 1
        while (!map.blocked(c + along[0] * length, r + along[1] * length, OPEN)) length++
        const end: Step = [c + along[0] * length, r + along[1] * length]
        if (length >= 5 && length <= 10 && flanked(...end, 1)) out.push({ c, r, length, along })
      }
    }
  }
  return out
}
