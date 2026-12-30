// The entity that hunts the players: a state machine over hearing, sight and A* paths. One `entity_step` is one 30 Hz
// tick. Deterministic: its only randomness is `Entity.rng`. Player ids are only ever compared, never used as indices.
import {
  ROOM_LOBBY, blocked, cell_of, dist, line_clear, type Doors, type MallMap, type Vec2,
} from './map.ts'
import { maze_pick, maze_rand, type Rng } from './maze.ts'
import { maze_cells_from, maze_room_cells } from './maze_check.ts'
import { DT, type PlayerState } from './move.ts'
import { F32_TAU, at, f, f32_to_int } from './num.ts'
import { find_path, nearest_open, path_index } from './path.ts'
import { hears, sees, type Noise } from './senses.ts'

/** Steps from cell to cell between where it appears and the lobby, at the least. */
const ENTITY_SPAWN_STEPS = 40
/** Only a noise carrying further than this ends the dormancy, as does this round tick. */
export const ENTITY_WAKE_RADIUS = 6
const ENTITY_WAKE_TICK = 1800
/** Metres per second. A hunt is a charge, then a while out of breath, then a charge again if it has somebody in sight. */
const ENTITY_WANDER = f(1.6)
const ENTITY_INVESTIGATE = f(2.4)
const ENTITY_SEARCH = f(2.4)
export const ENTITY_CHARGE = f(4.6)
export const ENTITY_WINDED = 2
export const ENTITY_CHARGE_TICKS = 120
/** How long it is out of breath, by the round's speed stage. */
export const ENTITY_WINDED_TICKS = [150, 120, 90] as const
const ENTITY_WAIT_TICKS = 90
const ENTITY_REPATH_TICKS = 6
export const ENTITY_LOST_TICKS = 60
export const ENTITY_SEARCH_TICKS = 240
/** Metres around the last sighting that a search covers. */
const ENTITY_SEARCH_RADIUS = 6
/** Random points tried for one that is open and in the circle, before going back to the middle. */
const ENTITY_SEARCH_TRIES = 8
const ENTITY_GRAB_REACH = 1
export const ENTITY_GRAB_TICKS = 9
/** No grab before this round tick. */
const ENTITY_GRACE_TICK = 150
const ENTITY_FEED_TICKS = 120
/** How long it stands there once somebody has torn loose. */
export const ENTITY_STUN_TICKS = 120
/** Metres within which a waypoint counts as reached, to absorb rounding. */
const ENTITY_ARRIVE = f(0.0001)
const U32_MAX = 0xffffffff

/** In `Holding` it has hold of its prey, and in `Stunned` it has just lost hold of them. */
export type EntState = 'Dormant' | 'Wander' | 'Investigate' | 'Hunt' | 'Search' | 'Feeding' | 'Holding' | 'Stunned'

export interface Entity {
  state: EntState
  pos: Vec2
  yaw: number
  /** Where it is heading. */
  target: Vec2
  prey: number | null
  /** Waypoints to `target`; `wp` is the next one. */
  path: Vec2[]
  wp: number
  /** `target` changed, or is due a repath, and `path` does not reflect it yet. */
  need_path: boolean
  /** Hunt: ticks until the next look at where the prey is. */
  repath_in: number
  /**
   * Outside a hunt, ticks before another path may be searched for. Set by a failure, and by investigating, where a
   * sprinting player would otherwise ask for one every tick.
   */
  path_hold: number
  /** Path searches made so far. */
  searches: number
  /** Ticks in the current state (Search, Feeding and Stunned are timed by it). */
  state_ticks: number
  /** Investigate: ticks spent at the noise, or failing to find a way to it. */
  wait_ticks: number
  /** Loudness of the noise being investigated. */
  heard: number
  last_seen: Vec2
  lost_ticks: number
  grab_ticks: number
  /** Hunt: ticks left of the charge it is in, this one included. */
  charge: number
  /** Ticks until it has its breath back. However a charge ends, it is out of breath after it. */
  winded: number
  /** How long that takes at the round's present speed stage. */
  rest: number
  rng: Rng
}

/** A player the entity may perceive: living and in the maze. */
export interface Seen {
  readonly id: number
  /** It cannot take hold of them for now, and goes for anybody else it sees first. */
  readonly immune?: boolean
  readonly st: Readonly<PlayerState>
}

export interface EntityOut {
  /**
   * The prey has been in reach long enough. The caller answers in the same tick with `entity_confirm_grab` or
   * `entity_reject_grab`.
   */
  grabbed: number | null
}

const ENTITY_WIRE: Readonly<Record<EntState, number>> = {
  Dormant: 0, Wander: 1, Investigate: 2, Hunt: 3, Search: 4, Feeding: 5, Holding: 7, Stunned: 8,
}
/** Hunting, but not charging. */
const ENTITY_WIRE_WINDED = 6

/** The Snapshot entity `state` byte of `shared/protocol.md`. */
export function entity_wire(e: Readonly<Pick<Entity, 'state' | 'charge'>>): number {
  return e.state === 'Hunt' && e.charge === 0 ? ENTITY_WIRE_WINDED : ENTITY_WIRE[e.state]
}

/** splitmix64, the same as the maze's; `maze_pick` is `entity_rand(mut rng) % n`. */
export const entity_rand = maze_rand

/** Uniform in [-1, 1). */
function entity_rand_signed(rng: Rng): number {
  // The top 24 bits, which an f32 holds exactly.
  return f(f(Number(entity_rand(rng) >> 40n) / 8388608) - 1)
}

/**
 * A dormant entity on a random spawn at least `ENTITY_SPAWN_STEPS` on foot from every cell of the lobby and hidden from
 * all players, else on the spawn that is the longest walk away. On a map without a lobby the walk is from the players'
 * spawns; one without entity spawns puts it on the open cell nearest the origin.
 */
export function entity_spawn(m: MallMap, players: readonly Seen[], seed: bigint, doors: Doors): Entity {
  const rng: Rng = { v: seed }
  const hidden: Vec2[] = []
  let farthest = nearest_open(m, { x: 0, z: 0 }, doors)
  // Below the -1 of a spawn that cannot be walked to, which is still better than none.
  let farthest_steps = -2
  const steps = maze_cells_from(m, entity_lobby(m), doors)
  for (const spot of m.entity_spawns) {
    const walk = at(steps, path_index(m, cell_of(m, spot)))
    let in_view = false
    for (const p of players) {
      if (line_clear(m, spot, p.st.pos, doors)) in_view = true
    }
    if (walk >= ENTITY_SPAWN_STEPS && !in_view) hidden.push(spot)
    if (walk > farthest_steps) {
      farthest = spot
      farthest_steps = walk
    }
  }
  const pos = hidden.length === 0 ? farthest : at(hidden, maze_pick(rng, hidden.length))
  return {
    state: 'Dormant',
    pos,
    yaw: 0,
    target: pos,
    prey: null,
    path: [],
    wp: 0,
    need_path: false,
    repath_in: 0,
    path_hold: 0,
    searches: 0,
    state_ticks: 0,
    wait_ticks: 0,
    heard: 0,
    last_seen: pos,
    lost_ticks: 0,
    grab_ticks: 0,
    charge: 0,
    winded: 0,
    rest: ENTITY_WINDED_TICKS[0],
    rng,
  }
}

/** The cells of the lobby, or those the players start on if the map has no such room. */
function entity_lobby(m: MallMap): number[] {
  for (const room of m.rooms) {
    if (room.kind === ROOM_LOBBY) return maze_room_cells(m, room)
  }
  return m.spawns.map((p) => path_index(m, cell_of(m, p)))
}

/** One tick. `players` are the living ones in the maze, `noises` what was made this tick. */
export function entity_step(
  e: Entity, m: MallMap, players: readonly Seen[], noises: readonly Noise[], round_tick: number, speed_stage: number,
  doors: Doors,
): EntityOut {
  const out: EntityOut = { grabbed: null }
  e.state_ticks = Math.min(e.state_ticks + 1, U32_MAX)
  e.rest = at(ENTITY_WINDED_TICKS, Math.min(speed_stage, ENTITY_WINDED_TICKS.length - 1))
  // Whatever it is doing, it gets its breath back; a charge begins further down.
  if (e.charge > 0) {
    e.charge -= 1
    if (e.charge === 0) e.winded = e.rest
  } else if (e.winded > 0) {
    e.winded -= 1
  }
  if (e.state === 'Feeding') {
    if (e.state_ticks >= ENTITY_FEED_TICKS) entity_enter(e, 'Wander')
    return out
  }
  // Until the caller says how that ended.
  if (e.state === 'Holding') return out
  if (e.state === 'Stunned') {
    if (e.state_ticks < ENTITY_STUN_TICKS) return out
    // Round where it lost them.
    entity_enter(e, 'Search')
    e.last_seen = e.pos
    entity_head_for(e, e.pos)
    return out
  }
  if (e.state === 'Dormant') {
    const noise = entity_loudest(e.pos, m, noises, doors)
    if (noise !== null && noise.radius > ENTITY_WAKE_RADIUS) {
      entity_investigate(e, noise)
    } else if (round_tick >= ENTITY_WAKE_TICK) {
      entity_enter(e, 'Wander')
    } else {
      return out
    }
  } else {
    entity_perceive(e, m, players, noises, doors)
  }
  // It charges for as long as its breath lasts, seen or not, and again only with its breath back and its prey in sight.
  if (e.state === 'Hunt' && e.lost_ticks === 0 && e.charge === 0 && e.winded === 0) e.charge = ENTITY_CHARGE_TICKS
  entity_act(e, m, doors)
  if (e.state === 'Hunt') out.grabbed = entity_grab(e, m, players, round_tick, doors)
  return out
}

/** The caller accepts the reported grab: the entity feeds. */
export function entity_confirm_grab(e: Entity): void {
  entity_enter(e, 'Feeding')
}

/** The caller accepts the reported grab, but the prey at `at` is not caught yet: it has hold of them, and does nothing else. */
export function entity_hold(e: Entity, prey: number, at: Vec2): void {
  entity_enter(e, 'Holding')
  e.prey = prey
  e.yaw = entity_yaw(f(at.x - e.pos.x), f(at.z - e.pos.z))
}

/** Whom it was holding has torn loose. */
export function entity_stun(e: Entity): void {
  entity_enter(e, 'Stunned')
}

/** The caller refuses the reported grab: the hunt goes on and the count starts again. */
export function entity_reject_grab(e: Entity): void {
  e.grab_ticks = 0
}

/** Changes state, dropping everything that belonged to the old one. A charge cut short leaves it as winded as a whole one. */
export function entity_enter(e: Entity, state: EntState): void {
  e.state = state
  e.state_ticks = 0
  e.wait_ticks = 0
  e.lost_ticks = 0
  e.grab_ticks = 0
  if (e.charge > 0) e.winded = e.rest
  e.charge = 0
  e.repath_in = 0
  e.prey = null
  e.path.length = 0
  e.wp = 0
  e.need_path = false
}

export function entity_head_for(e: Entity, target: Vec2): void {
  e.target = target
  e.need_path = true
}

function entity_investigate(e: Entity, n: Noise): void {
  if (e.state !== 'Investigate') entity_enter(e, 'Investigate')
  e.wait_ticks = 0
  e.heard = n.radius
  entity_head_for(e, n.pos)
}

/** The loudest of the noises heard at `ear`, the nearest of equally loud ones. */
function entity_loudest(ear: Vec2, m: MallMap, noises: readonly Noise[], doors: Doors): Noise | null {
  let best: Noise | null = null
  for (const n of noises) {
    if (!hears(m, ear, n, doors)) continue
    if (best !== null
      && (n.radius < best.radius || (n.radius === best.radius && dist(ear, n.pos) >= dist(ear, best.pos)))) {
      continue
    }
    best = n
  }
  return best
}

/** Whether it has walked all the path it has to its present target. */
function entity_arrived(e: Entity): boolean {
  return !e.need_path && e.wp >= e.path.length
}

/** Whether the hunted player is still in sight and close enough to grab. */
function entity_holds_prey(e: Entity, m: MallMap, players: readonly Seen[], doors: Doors): boolean {
  if (e.prey === null) return false
  for (const p of players) {
    if (p.id === e.prey) return dist(e.pos, p.st.pos) <= ENTITY_GRAB_REACH && sees(m, e.pos, e.yaw, p.st, doors)
  }
  return false
}

/**
 * Sight comes first: it starts or feeds a hunt, on the nearest player seen unless the prey is already within reach.
 * Outside a hunt a noise draws the entity: any noise, except that on the way to one only a later noise at least as loud
 * turns it aside.
 */
function entity_perceive(
  e: Entity, m: MallMap, players: readonly Seen[], noises: readonly Noise[], doors: Doors,
): void {
  let nearest: Seen | null = null
  let nearest_d = 0
  // Or else two players stepping about it in turn would restart the grab for ever.
  const keep = e.state === 'Hunt' && !players.some((p) => p.id === e.prey && p.immune) && entity_holds_prey(e, m, players, doors)
  for (const p of players) {
    if (keep && e.prey !== p.id) continue
    if (!sees(m, e.pos, e.yaw, p.st, doors)) continue
    const d = dist(e.pos, p.st.pos)
    const spared = p.immune ?? false
    const other = nearest?.immune ?? false
    if (nearest === null || (spared === other ? d < nearest_d : other)) {
      nearest = p
      nearest_d = d
    }
  }
  if (nearest !== null) {
    if (e.state !== 'Hunt') entity_enter(e, 'Hunt')
    if (e.prey !== null && e.prey !== nearest.id) e.grab_ticks = 0
    e.prey = nearest.id
    e.last_seen = nearest.st.pos
    e.lost_ticks = 0
    return
  }
  if (e.state === 'Hunt') {
    e.lost_ticks += 1
    if (e.lost_ticks >= ENTITY_LOST_TICKS) {
      entity_enter(e, 'Search')
      entity_head_for(e, e.last_seen)
    }
    return
  }
  const n = entity_loudest(e.pos, m, noises, doors)
  if (n !== null && (e.state !== 'Investigate' || entity_arrived(e) || n.radius >= e.heard)) entity_investigate(e, n)
}

function entity_speed(e: Entity): number {
  switch (e.state) {
    case 'Wander': return ENTITY_WANDER
    case 'Investigate': return ENTITY_INVESTIGATE
    case 'Search': return ENTITY_SEARCH
    case 'Hunt': return e.charge > 0 ? ENTITY_CHARGE : ENTITY_WINDED
    case 'Dormant':
    case 'Feeding':
    case 'Holding':
    case 'Stunned': return 0
  }
}

/** Runs the current state's timers, picks its target and moves. */
function entity_act(e: Entity, m: MallMap, doors: Doors): void {
  if (e.state === 'Search' && e.state_ticks >= ENTITY_SEARCH_TICKS) entity_enter(e, 'Wander')
  e.path_hold = Math.max(e.path_hold - 1, 0)
  let arrived = entity_arrived(e)
  if (e.state === 'Investigate' && arrived) {
    e.wait_ticks += 1
    if (e.wait_ticks >= ENTITY_WAIT_TICKS) {
      entity_enter(e, 'Wander')
      arrived = true
    }
  }
  if (e.state === 'Wander' && arrived) {
    entity_pick_wander(e, m)
  } else if (e.state === 'Search' && arrived) {
    entity_pick_search(e, m, doors)
  } else if (e.state === 'Hunt') {
    if (e.repath_in === 0) {
      // Unseen prey is chased to where it was last seen.
      entity_head_for(e, e.last_seen)
      e.repath_in = ENTITY_REPATH_TICKS
    }
    e.repath_in -= 1
  }
  // Before the search, which may change the state.
  const speed = entity_speed(e)
  if (e.need_path && (e.state === 'Hunt' || e.path_hold === 0)) entity_search_path(e, m, doors)
  entity_walk(e, f(speed * DT))
}

/**
 * Looks for a way to the target. A failure is not tried again at once: investigating gives up, the others choose another
 * target after a pause, and a hunt waits for its next repath.
 */
function entity_search_path(e: Entity, m: MallMap, doors: Doors): void {
  // Snapped first, so that every segment walked starts on an open cell.
  e.pos = nearest_open(m, e.pos, doors)
  e.wp = 0
  e.need_path = false
  e.searches = Math.min(e.searches + 1, U32_MAX)
  const found = find_path(m, e.pos, nearest_open(m, e.target, doors), doors, e.path)
  if (e.state === 'Hunt') return
  if (!found || e.state === 'Investigate') e.path_hold = ENTITY_REPATH_TICKS
  if (!found && e.state === 'Investigate') entity_enter(e, 'Wander')
}

/** Any of the map's places to wander to, the lobby included. With none it stays where it is. */
function entity_pick_wander(e: Entity, m: MallMap): void {
  if (m.wander.length === 0) return
  entity_head_for(e, at(m.wander, maze_pick(e.rng, m.wander.length)))
}

/** A random open point within reach of the last sighting. */
function entity_pick_search(e: Entity, m: MallMap, doors: Doors): void {
  for (let i = 0; i < ENTITY_SEARCH_TRIES; i++) {
    const dx = f(entity_rand_signed(e.rng) * ENTITY_SEARCH_RADIUS)
    const dz = f(entity_rand_signed(e.rng) * ENTITY_SEARCH_RADIUS)
    const p = { x: f(e.last_seen.x + dx), z: f(e.last_seen.z + dz) }
    if (dist(p, e.last_seen) <= ENTITY_SEARCH_RADIUS && !blocked(m, cell_of(m, p), doors)) {
      entity_head_for(e, p)
      return
    }
  }
  entity_head_for(e, e.last_seen)
}

/** Moves up to `metres` along the path, facing the way it goes. */
function entity_walk(e: Entity, metres: number): void {
  let left = metres
  while (left > 0 && e.wp < e.path.length) {
    const next = at(e.path, e.wp)
    const d = dist(e.pos, next)
    const dx = f(next.x - e.pos.x)
    const dz = f(next.z - e.pos.z)
    if (d > ENTITY_ARRIVE) e.yaw = entity_yaw(dx, dz)
    if (d <= f(left + ENTITY_ARRIVE)) {
      e.pos = next
      e.wp += 1
      left = f(left - d)
    } else {
      const part = f(left / d)
      e.pos = { x: f(e.pos.x + f(dx * part)), z: f(e.pos.z + f(dz * part)) }
      left = 0
    }
  }
}

/** The yaw units facing along (dx, dz): 0 is +z, turning toward +x. */
export function entity_yaw(dx: number, dz: number): number {
  const units = f(f(Math.atan2(dx, dz)) * f(65536 / F32_TAU))
  const turned = units < 0 ? f(units + 65536) : units
  return f32_to_int(turned, 0, U32_MAX) % 65536
}

/** Counts the ticks the prey has been in reach, and names it once there are enough. */
function entity_grab(
  e: Entity, m: MallMap, players: readonly Seen[], round_tick: number, doors: Doors,
): number | null {
  if (e.prey === null) return null
  let in_reach = false
  for (const p of players) {
    if (p.id === e.prey && dist(e.pos, p.st.pos) <= ENTITY_GRAB_REACH && line_clear(m, e.pos, p.st.pos, doors)) {
      in_reach = true
    }
  }
  if (!in_reach || round_tick < ENTITY_GRACE_TICK) {
    e.grab_ticks = 0
    return null
  }
  e.grab_ticks = Math.min(e.grab_ticks + 1, ENTITY_GRAB_TICKS)
  if (e.grab_ticks < ENTITY_GRAB_TICKS) return null
  return e.prey
}
