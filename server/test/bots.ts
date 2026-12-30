// Scripted players for whole rounds: what they send, tick by tick. For the simulation tests and `record.ts`.
import { BTN_INTERACT, BTN_SPRINT, BTN_STRUGGLE } from '../src/codec.ts'
import { entity_yaw } from '../src/entity.ts'
import { circle_blocked, dist, type MallMap, type Vec2 } from '../src/map.ts'
import { RADIUS } from '../src/move.ts'
import { at, f } from '../src/num.ts'
import { find_path, path_centre } from '../src/path.ts'
import { breaker_in_reach, round_doors } from '../src/round.ts'
import type { World } from '../src/world.ts'
import { MAP_TEST_OPEN, at as spot } from './helpers.ts'
import { world_test_input } from './world_helpers.ts'

/** Ticks between a bot's looks for a new path. */
const BOT_REPATH = 15

/** What one scripted player remembers between ticks. */
export interface Bot {
  conn: number
  path: Vec2[]
  wp: number
  goal: Vec2
  age: number
  seq: number
  /** Of a bot on tour, the place it is going to next. */
  leg: number
}

export function bots_new(players: number): Bot[] {
  return Array.from({ length: players }, (_, i) => (
    { conn: i + 1, path: [], wp: 0, goal: { x: 0, z: 0 }, age: 0, seq: 0, leg: i * 7 }
  ))
}

/** A breaker still to be thrown, a different one for each player while there are enough, or the exit once it is open. */
export function bot_goal(w: World, p: number): Vec2 {
  if (w.round.exit_open) return path_centre(w.map, at(w.map.exit_cells, 1))
  const left = w.map.breakers.filter((_, i) => (w.round.thrown & (1 << i)) === 0)
  return at(left, p % left.length)
}

/**
 * A path runs through cell centres, which beside a wall are closer to it than a player's radius: the nearest place to
 * `p` where a player can stand.
 */
function bot_clear(m: MallMap, p: Vec2): Vec2 {
  const shifts = [0, f(0.07), f(-0.07)]
  for (const dx of shifts) {
    for (const dz of shifts) {
      const q = spot(p.x + dx, p.z + dz)
      if (!circle_blocked(m, q, RADIUS, MAP_TEST_OPEN)) return q
    }
  }
  return p
}

/**
 * Bot `b`'s input for this tick as player `w.players[p]`: along the path to `goal`, or standing still and holding
 * interact once it is at a breaker there. Held, it presses every fourth tick.
 */
export function bot_input(w: World, b: Bot, p: number, goal: Vec2, sprint: boolean): Uint8Array {
  const { st: { pos }, held } = at(w.players, p)
  b.seq += 1
  if (held !== null) return world_test_input(b.seq, w.tick, 0, 0, 0, 0, b.seq % 4 === 0 ? BTN_STRUGGLE : 0)
  if (dist(pos, goal) < f(0.8) && breaker_in_reach(w.round, w.map, pos) !== null) {
    return world_test_input(b.seq, w.tick, 0, 0, 0, 0, BTN_INTERACT)
  }
  b.age += 1
  if (b.path.length === 0 || b.age >= BOT_REPATH || dist(goal, b.goal) > f(0.01)) {
    b.goal = goal
    b.age = 0
    b.wp = 0
    find_path(w.map, pos, goal, round_doors(w.round), b.path)
  }
  while (b.wp < b.path.length && dist(pos, bot_clear(w.map, at(b.path, b.wp))) < f(0.2)) b.wp += 1
  const next = b.wp < b.path.length ? bot_clear(w.map, at(b.path, b.wp)) : goal
  const yaw = entity_yaw(f(next.x - pos.x), f(next.z - pos.z))
  return world_test_input(b.seq, w.tick, 0, 127, yaw, 0, sprint ? BTN_SPRINT : 0)
}
