// Which lights work, and how badly. Pure: everything follows from the map, the seed, the stage of the round and which
// breakers have been thrown, so every player sees the same tubes lit.
import { ROOM_BREAKER, ROOM_LOBBY, type MallMap, type Room } from '../sim/map'
import { doorways } from '../sim/openings'
import type { Vec2 } from '../sim/types'

export type LightStage = 0 | 1 | 2

export interface Fixture {
  at: Vec2
  /** Lit without a breaker while the light stage is below this: 0 is never, 3 always. */
  until: number
  /** The breaker that powers it for good, or −1. Until that is thrown it is dark. */
  breaker: number
  /** It never quite works. */
  faulty: boolean
  /** Null in a corridor. */
  room: Room | null
  /** Failing lights elsewhere do not touch it. */
  steady: boolean
}

const ALWAYS = 3
/** Share of the corridors' tubes that work when a round starts. */
const CORRIDOR_SHARE = 0.25
const FAULTY_SHARE = 0.3
/** Metres to walk between tubes that belong together: every other block has one, 8 m apart. */
const NEIGHBOUR = 9
/** Metres to walk from one run of lit tubes to the next. Runs are first spread this far apart, and then less. */
const DARK = [23, 15]
const TRIES = 24
/** Metres on foot. The last tube this near to a breaker's room or to the exit never fails, so that they can be found. */
const NEAR_GOAL = 12

/** Deterministic 0..1 noise from three integers. */
export function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca6b) ^ Math.imul(c + 1, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296
}

// So that the choices below do not depend on each other.
const enum Roll { Start = 1, Length, Order, Faulty, Landmark, Which }

let last: { map: MallMap; seed: number; plan: readonly Fixture[] } | null = null

/** Every ceiling fixture, in the order of `map.lights`. The lights and the shell both ask, so the last answer is kept. */
export function planLights(map: MallMap, seed: number): readonly Fixture[] {
  if (last?.map !== map || last.seed !== seed) last = { map, seed, plan: plan(map, seed) }
  return last.plan
}

function plan(map: MallMap, seed: number): Fixture[] {
  const powers = new Map(map.breakers.map((at, id) => [map.roomAt(at), id]))
  const corridor: number[] = []
  const lobby: number[] = []
  const landmarks = new Map<number, number[]>()
  const out = map.lights.map((at, i): Fixture => {
    const room = map.roomAt(at)
    const isLobby = room?.kind === ROOM_LOBBY
    if (!room) corridor.push(i)
    else if (isLobby) lobby.push(i)
    else if (room.kind !== ROOM_BREAKER) landmarks.set(room.id, [...(landmarks.get(room.id) ?? []), i])
    return {
      at, until: isLobby ? ALWAYS : 0, faulty: false, room, steady: isLobby || room?.kind === ROOM_BREAKER,
      breaker: room?.kind === ROOM_BREAKER ? (powers.get(room) ?? -1) : -1,
    }
  })

  for (const [id, inside] of landmarks) {
    if (hash(id, Roll.Landmark, seed) > 0.7) continue
    const one = out[inside[Math.floor(hash(id, Roll.Which, seed) * inside.length)]!]!
    one.until = ALWAYS
    one.faulty = true
  }

  const walk = walker(map)
  const lit = runsOfLight(walk, map, corridor, lobby, seed)
  for (const i of lit) {
    out[i]!.until = ALWAYS
    out[i]!.faulty = hash(i, Roll.Faulty, seed) < FAULTY_SHARE
  }
  /** Who lights each place that has to be found in the late round, of those that are still lit. */
  const goals = [...map.rooms.filter((room) => room.kind === ROOM_BREAKER).flatMap((room) => doorways(map, room)), map.exitCells]
  const guards = goals.map((cells) => {
    const far = walk(cells)
    return new Set(lit.filter((i) => far[i]! <= NEAR_GOAL))
  })
  let left = lit.sort((a, b) => hash(b, Roll.Order, seed) - hash(a, Roll.Order, seed))
  for (const stage of [1, 2]) {
    let failing = left.length - Math.round(left.length / 2)
    left = left.filter((i) => {
      if (failing === 0 || guards.some((guard) => guard.size === 1 && guard.has(i))) return true
      failing--
      out[i]!.until = stage
      for (const guard of guards) guard.delete(i)
      return false
    })
  }
  return out
}

/** Picks tubes in runs of two or three that follow each other, with a long dark way between any two runs. */
function runsOfLight(walker: Walk, map: MallMap, corridor: readonly number[], lobby: readonly number[], seed: number): number[] {
  const walk = map.lights.map((at) => walker([map.cellOf(at)]))
  // Chance alone leaves some corners far from any light, so the most even of a few tries is taken.
  let best: number[] = []
  let least = Infinity
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const { lit, farthest } = scatterRuns(walk, corridor, lobby, seed + attempt * 7919)
    if (lit.length < best.length || (lit.length === best.length && farthest >= least)) continue
    best = lit
    least = farthest
  }
  return best
}

function scatterRuns(
  walk: readonly Float32Array[], corridor: readonly number[], lobby: readonly number[], seed: number,
): { lit: number[]; farthest: number } {
  const wanted = Math.round(corridor.length * CORRIDOR_SHARE)
  const rank = walk.map((_, i) => hash(i, Roll.Start, seed))
  const order = [...corridor].sort((a, b) => rank[a]! - rank[b]!)
  /** Metres from every fixture to the nearest lit one so far. */
  const away = new Float32Array(walk.length).fill(Infinity)
  const light = (i: number) => {
    for (let other = 0; other < away.length; other++) away[other] = Math.min(away[other]!, walk[i]![other]!)
  }
  lobby.forEach(light)
  const lit: number[] = []
  for (const dark of DARK) {
    for (const start of order) {
      // A run of one is only a lamp somebody forgot.
      if (lit.length > wanted - 2) break
      if (away[start]! < dark) continue
      const run = [start]
      const length = Math.min(hash(start, Roll.Length, seed) < 0.5 ? 2 : 3, wanted - lit.length)
      while (run.length < length) {
        const next = order.find((i) => away[i]! >= dark && !run.includes(i) && run.some((other) => walk[i]![other]! <= NEIGHBOUR))
        if (next === undefined) break
        run.push(next)
      }
      if (run.length < 2) continue
      lit.push(...run)
      run.forEach(light)
    }
  }
  return { lit, farthest: lit.length ? Math.max(...corridor.map((i) => away[i]!)) : Infinity }
}

const OPEN = { gate: true, exit: true }

/** Metres on foot, with all doors open, from the nearest of some cells to every fixture; Infinity if there is no way. */
type Walk = (from: readonly { c: number; r: number }[]) => Float32Array

function walker(map: MallMap): Walk {
  // With a border, so that no step leads off the grid.
  const wide = map.w + 2
  const cellAt = ({ c, r }: { c: number; r: number }) => (r + 1) * wide + c + 1
  const free = new Uint8Array(wide * (map.h + 2))
  for (let r = 0; r < map.h; r++) for (let c = 0; c < map.w; c++) if (!map.blocked(c, r, OPEN)) free[cellAt({ c, r })] = 1
  const lights = map.lights.map((p) => cellAt(map.cellOf(p)))
  const ways = [1, -1, wide, -wide]
  const steps = new Int32Array(free.length)
  const queue = new Int32Array(free.length)
  return (from) => {
    steps.fill(-1)
    let tail = 0
    for (const cell of from) {
      const at = cellAt(cell)
      steps[at] = 0
      queue[tail++] = at
    }
    for (let head = 0; head < tail; head++) {
      const here = queue[head]!
      for (let way = 0; way < 4; way++) {
        const next = here + ways[way]!
        if (!free[next] || steps[next]! >= 0) continue
        steps[next] = steps[here]! + 1
        queue[tail++] = next
      }
    }
    return Float32Array.from(lights, (to) => (steps[to]! < 0 ? Infinity : steps[to]! * map.cell))
  }
}

/** `powered` has a bit for every breaker that has been thrown. */
export function isLit(f: Fixture, stage: LightStage, powered: number): boolean {
  return f.breaker >= 0 ? ((powered >> f.breaker) & 1) === 1 : stage < f.until
}

/** Whether its tube is not burnt out: it is lit at some time of some round. */
export const works = (f: Fixture): boolean => f.breaker >= 0 || f.until > 0

/**
 * How long all tubes together hold one brightness: whatever makes them stutter changes only as one slot gives way to the
 * next. For whoever is sensitive to it no more than three flashes may fall in any second, of one lamp or of all that are
 * in view. A flash is there and back; at most six slots begin in a second, whatever the lamps then do.
 */
export const SLOT_MS = 180
const SLOTS_PER_BLACKOUT = 3

export const slotAt = (timeMs: number): number => Math.floor(timeMs / SLOT_MS)

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
const ease = (k: number) => k * k * (3 - 2 * k)

/** Brightness 0..1 of one light. `proximity` is 0 far from the threat and 1 on top of it; it may only change with the slot. */
export function flicker(lightIndex: number, slot: number, seed: number, proximity: number): number {
  const p = clamp01(proximity)
  const level = hash(lightIndex, slot, seed + 1)
  // Two layers: blackouts of half a second that only happen near the threat, and single-slot dips on top.
  const blackout = hash(lightIndex, Math.floor(slot / SLOTS_PER_BLACKOUT), seed + 2) < 0.5 * p * p
  const dip = hash(lightIndex, slot, seed) < 0.008 + 0.45 * p ** 1.5
  if (blackout || dip) return 0.35 * level * (1 - 0.8 * p)
  return 1 - (0.04 + 0.3 * p) * level
}

const FALTER_SLOTS = 5

/** Brightness 0..1 of a tube on its last legs: it swells, sinks, and goes out for a second or two. */
export function falter(lightIndex: number, slot: number, seed: number): number {
  const spell = Math.floor(slot / FALTER_SLOTS)
  const [a, b] = [hash(lightIndex, spell, seed + 3), hash(lightIndex, spell + 1, seed + 3)]
  const level = a + (b - a) * ease(slot / FALTER_SLOTS - spell)
  return level < 0.32 ? 0.05 : 0.25 + 0.65 * level
}

export const IGNITE_SLOTS = 3

/**
 * Brightness 0..1 of a tube whose power came on `age` slots ago: it stutters before it catches. What is left of the slot
 * in which that was it stays dark, so that it only ever changes with the others.
 */
export function ignite(lightIndex: number, age: number, seed: number): number {
  if (age < 0 || age >= IGNITE_SLOTS) return 1
  return age > 0 && hash(lightIndex, age, seed + 4) < 0.25 + (0.5 * age) / IGNITE_SLOTS ? 0.9 : 0.05
}

/** For whoever has asked for less, a lamp takes the whole of this time for every change. */
export const CALM_MS = 800
/** The most of it that may pass in one frame, however long that took: no lamp moves by more than a twentieth at once. */
const CALM_STEP_MS = 25
/** How far around its threshold a lamp is between dim and bright. */
const CALM_BAND = 0.15

/** How bright a lamp gets in one spell: nearly out in some, the more of them the nearer the threat, and unevenly dim in the rest. */
export function calmLevel(lightIndex: number, spell: number, seed: number, proximity: number, faulty: boolean): number {
  const p = clamp01(proximity)
  const level = hash(lightIndex, spell, seed + 5)
  const out = ease(clamp01((0.6 * p - hash(lightIndex, spell, seed + 6)) / CALM_BAND + 0.5))
  const bright = 1 - (0.04 + 0.5 * p) * level
  const dim = 0.25 * level * (1 - 0.6 * p)
  // Far from the threat none goes out, whatever its threshold.
  return (bright + (dim - bright) * out * clamp01(p / CALM_BAND)) * (faulty ? 0.25 + 0.65 * hash(lightIndex, spell, seed + 3) : 1)
}

/**
 * What the lamps do for whoever has asked for less, in place of all of the above: they dim and swell from one spell to
 * the next, just as often out of sorts near the threat, but never stutter. What a lamp is on its way to is settled as a
 * spell begins, so nothing that happens meanwhile, to the threat, the power or the clock, can make it jump or turn.
 */
export class CalmLamps {
  private readonly from: Float32Array
  private readonly to: Float32Array
  private passed = 0
  private begun = false

  constructor(count: number) {
    this.from = new Float32Array(count)
    this.to = new Float32Array(count)
  }

  /** Moves on by a frame. True if a spell begins: then `next` is to be called for every lamp. */
  tick(dtMs: number): boolean {
    this.passed += Math.min(dtMs, CALM_STEP_MS)
    if (this.begun && this.passed < CALM_MS) return false
    this.passed = this.begun ? this.passed - CALM_MS : 0
    return true
  }

  /** `level` is where the lamp is to be at the end of the spell. The very first one it has at once. */
  next(i: number, level: number): void {
    this.from[i] = this.begun ? this.to[i]! : level
    this.to[i] = level
    if (i === this.to.length - 1) this.begun = true
  }

  at(i: number): number {
    return this.from[i]! + (this.to[i]! - this.from[i]!) * ease(this.passed / CALM_MS)
  }
}
