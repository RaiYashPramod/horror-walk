// Whether a chase can be got away from: a player moved by their own inputs, and the entity after them, tick by tick.
import { expect, test } from 'vitest'
import { BTN_CROUCH, BTN_SPRINT } from '../src/codec.ts'
import { ENTITY_CHARGE_TICKS, entity_step, entity_yaw, type Seen } from '../src/entity.ts'
import { cell_of, circle_blocked, dist, is_cover, line_clear, type MallMap, type Vec2 } from '../src/map.ts'
import { generate_maze } from '../src/maze.ts'
import { maze_cells_from } from '../src/maze_check.ts'
import { RADIUS, move_step, type PlayerState } from '../src/move.ts'
import { at, f } from '../src/num.ts'
import { find_path, path_centre, path_index } from '../src/path.ts'
import { noise_of } from '../src/senses.ts'
import { entity_test_at } from './entity_helpers.ts'
import { fresh, pad } from './helpers.ts'
import { world_test_map, world_test_mid } from './world_helpers.ts'

const DOORS = { gate: true, exit: false }
/** How far from the player it is when it sees them, in metres. */
const LEAD = 8

interface Run {
  /** The tick in which its grab would land; null if none did before it gave up. */
  grabbed: number | null
  /** The first charge was over by then. */
  outlasted: boolean
}

/**
 * `p` runs along `way` for as long as they can and crouches at its end; the entity, at `ghost`, sees them as they set
 * off. Ends with a grab, or once it wanders off, or after a minute.
 */
function chase(m: MallMap, p: PlayerState, way: readonly Vec2[], ghost: Vec2): Run {
  const e = entity_test_at(m, ghost, 'Wander')
  e.yaw = entity_yaw(f(p.pos.x - ghost.x), f(p.pos.z - ghost.z))
  let wp = 0
  let st = p
  for (let t = 1; t <= 1800; t++) {
    while (wp < way.length && dist(st.pos, at(way, wp)) < 0.2) wp += 1
    const to = wp < way.length ? at(way, wp) : null
    const from = st.pos
    const yaw = to === null ? 0 : entity_yaw(f(to.x - from.x), f(to.z - from.z))
    st = move_step(st, { ...pad(0, to === null ? 0 : 127, to === null ? BTN_CROUCH : BTN_SPRINT), yaw }, m, DOORS)
    const noise = noise_of(st, st.pos !== from)
    const seen: Seen = { id: 1, st }
    const { grabbed } = entity_step(e, m, [seen], noise === null ? [] : [noise], 300 + t, 0, DOORS)
    if (grabbed !== null) return { grabbed: t, outlasted: t > ENTITY_CHARGE_TICKS }
    if (e.state === 'Wander') break
  }
  return { grabbed: null, outlasted: true }
}

/** Where a player can stand in or next to the middle of a cell. */
function stand(m: MallMap, p: Vec2): Vec2 | null {
  for (const dx of [0, f(0.07), f(-0.07)]) {
    for (const dz of [0, f(0.07), f(-0.07)]) {
      const q = { x: f(p.x + dx), z: f(p.z + dz) }
      if (!circle_blocked(m, q, RADIUS, DOORS)) return q
    }
  }
  return null
}

/**
 * Every way in `m` to some cover, round a corner, for somebody whom the entity sees from `LEAD` metres behind them: it
 * stands where the way began. The run is 6 to 16 m long.
 */
function* flights(m: MallMap): Generator<{ way: Vec2[]; ghost: Vec2 }> {
  for (let r = 0; r < m.h; r += 1) {
    for (let c = r % 3; c < m.w; c += 3) {
      const cover = { c, r }
      if (!is_cover(m, cover) || stand(m, path_centre(m, cover)) === null) continue
      const steps = maze_cells_from(m, [path_index(m, cover)], DOORS)
      for (const ghost of m.wander) {
        const far = at(steps, path_index(m, cell_of(m, ghost)))
        if (far < 28 || far > 48) continue
        const path: Vec2[] = []
        if (!find_path(m, ghost, path_centre(m, cover), DOORS, path)) continue
        const begins = path.findIndex((p) => dist(p, ghost) >= LEAD)
        const start = path[begins]
        if (start === undefined || !line_clear(m, ghost, start, DOORS) || line_clear(m, start, at(path, path.length - 1), DOORS)) continue
        const way = path.slice(begins).map((p) => stand(m, p))
        if (way.every((p) => p !== null)) yield { way, ghost }
      }
    }
  }
}

test('chase: with a lead of 8 m, round a corner and into cover, a sprinting player outlasts the charge nine times in ten', () => {
  let tried = 0
  let charge = 0
  let whole = 0
  for (let seed = 1n; seed <= 40n; seed++) {
    const m = generate_maze(seed, 11)
    for (const { way, ghost } of flights(m)) {
      const start = at(way, 0)
      const { grabbed, outlasted } = chase(m, fresh(start.x, start.z), way, ghost)
      tried += 1
      if (outlasted) charge += 1
      if (grabbed === null) whole += 1
    }
  }
  console.error(`chase: of ${tried} flights into cover, ${charge} outlasted the charge and ${whole} the search too`)
  expect(tried).toBeGreaterThan(50)
  expect(charge / tried).toBeGreaterThan(0.9)
  // The rest hid within its reach of where it last saw them; more of them are found by the search.
  expect(whole / tried).toBeGreaterThan(0.5)
})

test('chase: on a straight open floor with nothing left to run on, they do not', () => {
  const m = world_test_map(8, 160, [])
  const ghost = world_test_mid(4, 4)
  const run = (lead: number, stamina: number): Run =>
    chase(m, { ...fresh(ghost.x, ghost.z + lead), stamina, winded: stamina === 0 }, [world_test_mid(4, 156)], ghost)
  // Two seconds of walking give back enough breath to run a little: with this lead that just outlasts the first charge,
  // and no more than that.
  const tired = run(LEAD, 0)
  expect(tired.grabbed).not.toBeNull()
  // Any nearer, not even that.
  for (const lead of [3, 4, 5, 6]) {
    const { grabbed } = run(lead, 0)
    expect(grabbed).not.toBeNull()
    expect(grabbed!).toBeLessThanOrEqual(ENTITY_CHARGE_TICKS)
  }
  // Rested, they outrun that charge even there.
  expect(run(LEAD, 1).outlasted).toBe(true)
})
