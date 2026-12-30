// What world.test.ts shares with the breaker, lifecycle, round, entity and simulation tests.
//
// It drives `World` as the network does: encoded client bytes in, `Outbound` bytes decoded. The decoder is strict about
// lengths, so it also checks what the encoders wrote.
import { Bytes, Reader, str_len, to_str } from '../src/bytes.ts'
import type {
  EntitySnap, GameEvent, PlayerSnap, ResultRow, Results, RosterRow, Snapshot, Welcome,
} from '../src/codec.ts'
import { entity_spawn, type Entity } from '../src/entity.ts'
import { parse_map, type MallMap, type Vec2 } from '../src/map.ts'
import { maze_pick as world_test_rand } from '../src/maze.ts'
import { Trap } from '../src/num.ts'
import { request_start } from '../src/round.ts'
import { SESSION_VERSION } from '../src/session.ts'
import { World, world_line_up, world_lobby_count, world_send_events, type Outbound } from '../src/world.ts'
import { MAP_TEST_OPEN, at as spot, check } from './helpers.ts'

/** `entity_rand(mut state) % n`. */
export { world_test_rand }

/** A cell of a test map and the character painted on it. */
export type Mark = readonly [c: number, r: number, kind: string]

export type Msg =
  | { kind: 'Welcome'; w: Welcome }
  | { kind: 'Snap'; s: Snapshot }
  | { kind: 'Event'; e: GameEvent }
  | { kind: 'Roster'; rows: RosterRow[] }
  | { kind: 'Pong'; nonce: number; client_ms: number; server_ms: number; tick: number }
  | { kind: 'Results'; r: Results }
  | { kind: 'Reject'; reason: number }
  | { kind: 'MapData'; part: number; parts: number }

/** `v`, which must be there. */
export function some<T>(v: T | null | undefined): T {
  if (v === null || v === undefined) throw new Trap('nothing there')
  return v
}

/** An open floor of `w` x `h` 0.5 m cells with `marks` painted on it. */
export function world_test_map(w: number, h: number, marks: readonly Mark[], id = 5): MallMap {
  const rows = Array.from({ length: h }, () => new Array<string>(w).fill('.'))
  for (const [c, r, kind] of marks) {
    const row = rows[r]
    if (row !== undefined && c >= 0 && c < w) row[c] = kind
  }
  return parse_map(JSON.stringify({ id, cell: 0.5, w, h, rows: rows.map((row) => row.join('')) }))
}

/**
 * 20 m x 40 m: spawns along the top, a breaker (0) below spawns 0 and 1 and another (1) below spawn 3, a third (2) far
 * down, the entity's spawn at the end and a one-cell exit at r = 20.
 */
export function world_test_hall(): MallMap {
  return world_test_map(40, 80, [
    [5, 3, 'P'], [7, 3, 'P'], [20, 3, 'P'], [30, 3, 'P'], [6, 4, 'B'], [30, 5, 'B'], [5, 20, 'E'], [20, 60, 'B'],
    [20, 77, 'M'],
  ])
}

/** The centre of cell (c, r). */
export const world_test_mid = (c: number, r: number): Vec2 => spot((c + 0.5) * 0.5, (r + 0.5) * 0.5)

/** `world_on(map, 7, 0)`. */
export const world_test_on = (m: MallMap): World => new World(m, 7n, 0n)

export const world_test_new = (): World => world_test_on(world_test_hall())

/** `browser` is sixteen times that byte, as `token` is: every token has a browser of its own unless told otherwise. */
export function world_test_hello(ver: number, token: number, name: string, browser = token): Uint8Array {
  const b = new Bytes()
  b.push_byte(1)
  b.push_byte(ver)
  for (let i = 0; i < 16; i++) b.push_byte(token)
  for (let i = 0; i < 16; i++) b.push_byte(browser)
  b.push_byte(str_len(name))
  b.push_str(name)
  return b.view_of()
}

export function world_test_input(
  seq: number, view: number, mx: number, mz: number, yaw: number, pitch: number, buttons: number,
): Uint8Array {
  const b = new Bytes()
  b.push_byte(2)
  b.push_u32_le(seq)
  b.push_u32_le(view)
  b.push_byte(mx)
  b.push_byte(mz)
  b.push_u16_le(yaw)
  b.push_u16_le(pitch)
  b.push_byte(buttons)
  return b.view_of()
}

const u8 = (r: Reader): number => some(r.u8())
const u16 = (r: Reader): number => some(r.u16_le())
const u32 = (r: Reader): number => some(r.u32_le())
const i16 = (r: Reader): number => (u16(r) << 16) >> 16

function world_test_event(r: Reader): GameEvent {
  const kind = u8(r)
  switch (kind) {
    case 1: return { kind: 'Caught', player: u8(r) }
    case 2: return { kind: 'Escaped', player: u8(r), seconds_left: u16(r) }
    case 3: return { kind: 'BreakerThrown', id: u8(r), player: u8(r) }
    case 4: return { kind: 'ExitOpen' }
    case 5: return { kind: 'LightsFail', stage: u8(r) }
    case 6: return { kind: 'Countdown', seconds: u8(r) }
    case 7: return { kind: 'Joined', player: u8(r) }
    default: throw new Trap(`event ${kind}`)
  }
}

function world_test_snapshot(r: Reader): Snapshot {
  // The fields of a literal are read in the order they are written.
  const head = {
    tick: u32(r), phase: u8(r), time_left_s: u16(r), light_stage: u8(r), breakers: u8(r), needed: u8(r), doors: u8(r),
    hold: u8(r), ack_seq: u32(r), stamina: u8(r),
  }
  const players = Array.from({ length: u8(r) }, (): PlayerSnap => ({
    id: u8(r), flags: u8(r), floor: u8(r), x: i16(r), z: i16(r), yaw: u16(r), pitch: i16(r),
    grabs: u8(r), struggle: u8(r), struggle_left: u8(r),
  }))
  const ent_flags = u8(r)
  let entity: EntitySnap | null = null
  if ((ent_flags & 1) !== 0) entity = { state: u8(r), floor: u8(r), x: i16(r), z: i16(r), yaw: u16(r) }
  else check(ent_flags === 0, 'flags of an entity that is not there')
  return { ...head, players, ent_flags, entity }
}

function world_test_body(kind: number, r: Reader): Msg {
  switch (kind) {
    case 0x81:
      return {
        kind: 'Welcome',
        w: {
          ver: u8(r), player_id: u8(r), tick: u32(r), tick_hz: u8(r), snap_hz: u8(r), phase: u8(r), seed_lo: u32(r),
          flicker_seed: u32(r),
        },
      }
    case 0x82: return { kind: 'Snap', s: world_test_snapshot(r) }
    case 0x83: return { kind: 'Event', e: world_test_event(r) }
    case 0x84:
      return {
        kind: 'Roster',
        rows: Array.from({ length: u8(r) }, () => ({ id: u8(r), name: to_str(some(r.take(u8(r)))) ?? '?' })),
      }
    case 0x85: return { kind: 'Pong', nonce: u32(r), client_ms: u32(r), server_ms: u32(r), tick: u32(r) }
    case 0x86: {
      const rows = Array.from({ length: u8(r) }, (): ResultRow => ({ id: u8(r), outcome: u8(r), seconds_left: u16(r) }))
      return { kind: 'Results', r: { rows, team_score: u16(r) } }
    }
    case 0x87: return { kind: 'Reject', reason: u8(r) }
    case 0x89: {
      const part = u8(r)
      const parts = u8(r)
      check(part < parts)
      // The body is codec.test.ts's to check.
      r.take(r.remaining())
      return { kind: 'MapData', part, parts }
    }
    default: throw new Trap(`message ${kind}`)
  }
}

/** Checks that `bytes` is one whole server message and nothing more. */
export function world_test_decode(bytes: Uint8Array): Msg {
  const r = new Reader(bytes)
  const msg = world_test_body(u8(r), r)
  check(r.remaining() === 0, 'more than one message')
  return msg
}

/** The messages `out` holds for `conn`, in order. */
export function world_test_to(out: readonly Outbound[], conn: number): Msg[] {
  return out.filter((o) => o.conn === conn && o.bytes.len() > 0).map((o) => world_test_decode(o.bytes.view_of()))
}

const LETTERS: Readonly<Record<Msg['kind'], string>> = {
  Welcome: 'W', Snap: 'S', Event: 'E', Roster: 'R', Pong: 'P', Results: 'F', Reject: 'X', MapData: 'M',
}

export function world_test_kinds(out: readonly Outbound[], conn: number): string {
  return world_test_to(out, conn).map((m) => LETTERS[m.kind]).join('')
}

export function world_test_closed(out: readonly Outbound[], conn: number): number | null {
  return out.find((o) => o.conn === conn && o.close !== null)?.close ?? null
}

export function world_test_events(out: readonly Outbound[], conn: number): GameEvent[] {
  return world_test_to(out, conn).flatMap((m) => (m.kind === 'Event' ? [m.e] : []))
}

export function world_test_snaps(out: readonly Outbound[], conn: number): Snapshot[] {
  return world_test_to(out, conn).flatMap((m) => (m.kind === 'Snap' ? [m.s] : []))
}

export function world_test_welcomes(out: readonly Outbound[], conn: number): Welcome[] {
  return world_test_to(out, conn).flatMap((m) => (m.kind === 'Welcome' ? [m.w] : []))
}

export function world_test_rosters(out: readonly Outbound[], conn: number): RosterRow[][] {
  return world_test_to(out, conn).flatMap((m) => (m.kind === 'Roster' ? [m.rows] : []))
}

/** The Results that `out` holds for `conn`, of which there must be some. */
export function world_test_results(out: readonly Outbound[], conn: number): Results {
  return some(world_test_to(out, conn).flatMap((m) => (m.kind === 'Results' ? [m.r] : []))[0])
}

/** The Reject reason sent to `conn`, 0 for none; checks that the connection closes with 1000. */
export function world_test_rejected(out: readonly Outbound[], conn: number): number {
  for (const m of world_test_to(out, conn)) {
    if (m.kind !== 'Reject') continue
    check(world_test_closed(out, conn) === 1000)
    return m.reason
  }
  return 0
}

export function world_test_send(w: World, conn: number, payload: ArrayLike<number>): Outbound[] {
  const out: Outbound[] = []
  w.on_message(conn, Uint8Array.from(payload), 0n, out)
  return out
}

/** Opens `conn` and says Hello with a token of sixteen `token` bytes. */
export function world_test_knock(w: World, conn: number, token: number, browser = token): Outbound[] {
  w.on_open(conn)
  return world_test_send(w, conn, world_test_hello(SESSION_VERSION, token, `p${token}`, browser))
}

/** As `world_test_knock`, checking that it is let in; returns the player id. */
export function world_test_join(w: World, conn: number, token: number, browser = token): number {
  const out = world_test_knock(w, conn, token, browser)
  const kinds = world_test_kinds(out, conn)
  // Into a round that is on, everybody is told.
  check(kinds === 'WRM' || kinds === 'WRME', `a hello was answered with ${kinds}`)
  return some(world_test_welcomes(out, conn)[0]).player_id
}

export function world_test_step(w: World): Outbound[] {
  return world_test_steps(w, 1)
}

export function world_test_steps(w: World, n: number): Outbound[] {
  const out: Outbound[] = []
  for (let i = 0; i < n; i++) w.step(out)
  return out
}

/** The last snapshot for `conn` in the next two ticks. */
export function world_test_look(w: World, conn: number): Snapshot {
  return some(world_test_snaps(world_test_steps(w, 2), conn).at(-1))
}

/**
 * Starts the round and runs the countdown out, on whatever map there is: a player pressing start would get a maze of the
 * right size instead.
 */
export function world_test_open(w: World): Outbound[] {
  const out: Outbound[] = []
  const ev: GameEvent[] = []
  request_start(w.round, world_lobby_count(w), ev)
  check(w.round.phase === 'Countdown')
  world_line_up(w)
  world_send_events(w, ev, out)
  for (let i = 0; i < 150; i++) w.step(out)
  check(gate_is_open(w))
  return out
}

const gate_is_open = (w: World): boolean => w.round.phase === 'Round'

/** A round just opened with `n` players, player i on connection i + 1 with token i + 1, who are all there to play. */
export function world_test_round(n: number): World {
  const w = world_test_new()
  for (let i = 0; i < n; i++) check(world_test_join(w, i + 1, i + 1) === i)
  world_test_open(w)
  for (const p of w.players) Object.assign(p, { arrived: true, arriving: 0 })
  return w
}

export const world_test_entity = (w: World): Entity => some(w.ent)

/** A hunting entity at `pos` that is past the grace period. */
export function world_test_hunter(w: World, pos: Vec2): void {
  w.ent = { ...entity_spawn(w.map, [], 7n, MAP_TEST_OPEN), pos, target: pos, state: 'Hunt' }
  w.round.phase_ticks = 200
}

/** The sizes of the mazes in the MapData for `conn`, in cells, in order. */
export function lifecycle_test_sizes(out: readonly Outbound[], conn: number): number[] {
  const sizes: number[] = []
  for (const o of out) {
    if (o.conn !== conn || o.bytes.len() === 0) continue
    const r = new Reader(o.bytes.view_of())
    if (u8(r) !== 0x89) continue
    if (u8(r) !== 0) continue
    u8(r)
    r.take(8)
    sizes.push(u16(r))
  }
  return sizes
}
