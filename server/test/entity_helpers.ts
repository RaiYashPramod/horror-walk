// What entity.test.ts shares with maze.test.ts.
import { entity_spawn, entity_step, type EntState, type Entity, type Seen } from '../src/entity.ts'
import type { MallMap, Vec2 } from '../src/map.ts'
import type { Noise } from '../src/senses.ts'
import { MAP_TEST_OPEN } from './helpers.ts'

/** An entity standing at `pos` facing +z, in `state`. */
export function entity_test_at(m: MallMap, pos: Vec2, state: EntState): Entity {
  return { ...entity_spawn(m, [], 7n, MAP_TEST_OPEN), pos, target: pos, state }
}

export function entity_test_step(
  e: Entity, m: MallMap, players: readonly Seen[], noises: readonly Noise[], round_tick: number,
): number | null {
  return entity_step(e, m, players, noises, round_tick, 0, MAP_TEST_OPEN).grabbed
}
