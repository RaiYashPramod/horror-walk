// Connections and what clients say on them: joining, reconnecting, leaving, and queueing inputs for `World.step`.
// Everything a client can send arrives in `session_on_message`. The four `session_on_*` functions are
// methods of `World` in all but place.
import { Bytes } from './bytes.ts'
import {
  C_HELLO, PROTOCOL_VERSION, decode_client, encode_map_data, encode_pong, encode_reject, encode_signal, encode_welcome, type ClientMsg, type GameEvent,
  type Input,
} from './codec.ts'
import { dist, type Vec2 } from './map.ts'
import { MAZE_BLOCK } from './maze.ts'
import { RADIUS, type PlayerState } from './move.ts'
import { at, f } from './num.ts'
import { phase_wire, request_start } from './round.ts'
import {
  WORLD_ALLOWANCE, WORLD_ARRIVING_TICKS, WORLD_FLICKER, same_token, world_admits, world_blocks_for, world_broadcast, world_change_maze, world_clear_inputs,
  world_derive, world_discard_oldest, world_index, world_line_up, world_lobby_count, world_roster, world_send,
  world_send_events, world_spawn_point, type Outbound, type Player, type World,
} from './world.ts'

export const SESSION_VERSION = PROTOCOL_VERSION
const SESSION_TICK_HZ = 30
const SESSION_SNAP_HZ = 15
export const SESSION_MAX_PLAYERS = 4
/** Inputs a player may have waiting. */
const SESSION_QUEUE = 8
/**
 * What a player may have passed on to others, apart from their inputs: so many messages and bytes at once, and so many
 * more each tick (15 messages and 15 KiB a second). Setting up voice with three others takes about 60 messages and
 * 25 KiB. Three players who use up all their bytes on the fourth stay far below `MAX_OUTBOX`, at which that one would
 * be dropped.
 */
export const SIGNAL_BURST = 120
const SIGNAL_REFILL = 0.5
export const SIGNAL_BURST_BYTES = 131_072
const SIGNAL_REFILL_BYTES = 512
/** The most characters of a name. The protocol has room for no more than as many bytes. */
const SESSION_NAME = 16
/** No spawn point with a player this close (metres) is free. */
const SESSION_ELBOW_ROOM = f(2 * RADIUS)

const SESSION_FULL = 1
const SESSION_BAD_VERSION = 2
const SESSION_BAD_HELLO = 3

/**
 * WebSocket close codes: a rejected Hello, a client that breaks the protocol, and a connection replaced by a newer one
 * with the same token (which tells the client not to reconnect).
 */
const SESSION_CLOSE_NORMAL = 1000
const SESSION_CLOSE_TAKEN_OVER = 4001
const SESSION_CLOSE_VIOLATION = 1008

export function session_on_open(w: World, conn: number): void {
  if (!w.conns.includes(conn)) w.conns.push(conn)
}

/** Whether a valid Hello has made `conn` a player. */
export function session_is_joined(w: World, conn: number): boolean {
  return world_player_on(w, conn) !== null
}

/** The player, if there is one, stays for a while in case they come back. */
export function session_on_close(w: World, conn: number): void {
  w.conns = w.conns.filter((c) => c !== conn)
  for (const p of w.players) {
    if (p.conn !== conn) continue
    p.conn = null
    p.gone_ticks = 0
    world_clear_inputs(p)
  }
}

/**
 * A malformed Hello is rejected. Anything else undecodable, and anything but Hello from a connection that has not
 * joined, closes the connection as a violation. Messages still arriving on one that was told to close are ignored.
 */
export function session_on_message(
  w: World, conn: number, payload: Uint8Array, now_ns: bigint, out: Outbound[],
): void {
  if (!w.conns.includes(conn)) return
  const msg = decode_client(payload)
  if (msg === null) {
    if (payload.length > 0 && payload[0] === C_HELLO) {
      world_reject(w, conn, SESSION_BAD_HELLO, out)
      return
    }
    world_dismiss(w, conn, new Bytes(), SESSION_CLOSE_VIOLATION, out)
    return
  }
  if (msg.kind === 'Hello') {
    world_hello(w, conn, msg, out)
    return
  }
  const i = world_player_on(w, conn)
  if (i === null) {
    world_dismiss(w, conn, new Bytes(), SESSION_CLOSE_VIOLATION, out)
    return
  }
  switch (msg.kind) {
    case 'Input':
      world_queue_input(at(w.players, i), msg.inp, w.tick)
      break
    case 'Ping': {
      const ms = now_ns > w.start_ns ? (now_ns - w.start_ns) / 1_000_000n : 0n
      const bytes = new Bytes()
      encode_pong(bytes, msg.nonce, msg.client_ms, Number(BigInt.asUintN(32, ms)), w.tick)
      world_send(conn, bytes, out)
      break
    }
    case 'Start':
      world_start(w, out)
      break
    case 'Signal':
      world_relay_signal(w, at(w.players, i), msg.to, msg.payload, out)
      break
    default:
      msg satisfies never
  }
}

export function world_player_on(w: World, conn: number): number | null {
  for (let i = 0; i < w.players.length; i++) {
    if (at(w.players, i).conn === conn) return i
  }
  return null
}

/** Sends `bytes`, closes the connection with `code` and listens to it no more. */
function world_dismiss(w: World, conn: number, bytes: Bytes, code: number, out: Outbound[]): void {
  w.on_close(conn)
  out.push({ conn, bytes, close: code })
}

function world_reject(w: World, conn: number, reason: number, out: Outbound[]): void {
  const bytes = new Bytes()
  encode_reject(bytes, reason)
  world_dismiss(w, conn, bytes, SESSION_CLOSE_NORMAL, out)
}

/**
 * Passes `payload` on to player `to` unread, under the sender's own id. Dropped without a word if there is no such player
 * on a connection, or if it is more than `p` may send.
 */
function world_relay_signal(w: World, p: Player, to: number, payload: Uint8Array, out: Outbound[]): void {
  const ticks = (w.tick - p.signal_tick) >>> 0
  p.signal_tick = w.tick
  p.signal_messages = Math.min(p.signal_messages + ticks * SIGNAL_REFILL, SIGNAL_BURST)
  p.signal_bytes = Math.min(p.signal_bytes + ticks * SIGNAL_REFILL_BYTES, SIGNAL_BURST_BYTES)
  if (p.signal_messages < 1 || p.signal_bytes < payload.length) return
  p.signal_messages -= 1
  p.signal_bytes -= payload.length
  const i = world_index(w, to)
  const conn = i === null || to === p.id ? null : at(w.players, i).conn
  if (conn === null) return
  const bytes = new Bytes()
  encode_signal(bytes, p.id, payload)
  world_send(conn, bytes, out)
}

/** Stale and repeated inputs are ignored; a full queue loses its oldest. */
function world_queue_input(p: Player, inp: Input, now: number): void {
  if (inp.seq <= p.accepted_seq) return
  p.accepted_seq = inp.seq
  if (p.queue.length >= SESSION_QUEUE) world_discard_oldest(p, now)
  p.queue.push(inp)
}

/**
 * Starts the countdown from the lobby, in a maze of the size for those connected: a new one, if the present one is of
 * another size.
 */
function world_start(w: World, out: Outbound[]): void {
  const players = world_lobby_count(w)
  if (w.round.phase !== 'Lobby' || players === 0) return
  const blocks = world_blocks_for(players)
  if (w.map.w !== blocks * MAZE_BLOCK) world_change_maze(w, blocks, out)
  else world_line_up(w)
  const ev: GameEvent[] = []
  request_start(w.round, players, ev)
  world_send_events(w, ev, out)
}

/**
 * A repeat of a Hello already answered is ignored. A known token takes its player over, even from a connection that
 * still looks alive: a phone that changes networks is back before the server notices that the old connection died. A new
 * token gets a new player. One connection never has two players, nor one player two connections.
 */
function world_hello(
  w: World, conn: number, { ver, token, browser, name }: Extract<ClientMsg, { kind: 'Hello' }>, out: Outbound[],
): void {
  if (ver !== SESSION_VERSION) {
    world_reject(w, conn, SESSION_BAD_VERSION, out)
    return
  }
  let known: number | null = null
  for (let i = 0; i < w.players.length; i++) {
    if (same_token(at(w.players, i).token, token)) known = i
  }
  const mine = world_player_on(w, conn)
  if (mine !== null && mine !== known) {
    world_dismiss(w, conn, new Bytes(), SESSION_CLOSE_VIOLATION, out)
    return
  }
  // Said again by a player already in: nothing to do, and nothing worth sending to anyone.
  if (mine !== null) return
  let id: number
  if (known !== null) {
    const p = at(w.players, known)
    id = p.id
    if (p.conn !== null) world_dismiss(w, p.conn, new Bytes(), SESSION_CLOSE_TAKEN_OVER, out)
    world_resume(p, conn, session_name(name, id))
  } else {
    const free = world_free_id(w)
    if (free === null) {
      world_reject(w, conn, SESSION_FULL, out)
      return
    }
    id = free
    world_join(w, conn, id, token, browser, session_name(name, id))
  }
  world_greet(w, conn, id, out)
  // After the greeting, so that they know who that is, and the newcomer which maze.
  if (known === null && w.players.at(-1)?.outcome === 'Inside') {
    world_send_events(w, [{ kind: 'Joined', player: id }], out)
  }
}

/**
 * `name` fit to show to others: without control characters, without what turns the direction of the text and what nobody
 * can see, with single spaces, and cut to size; `Player-n` if nothing is left. The client does the same in `names.ts`.
 */
export function session_name(name: string, id: number): string {
  let clean = ''
  let n = 0
  let gap = false
  // By code point.
  for (const char of name) {
    const c = char.codePointAt(0)!
    if (session_is_space(c)) {
      gap = n > 0
      continue
    }
    if (session_is_unfit(c)) continue
    const more = gap ? 2 : 1
    if (n + more > SESSION_NAME) break
    if (gap) clean += ' '
    clean += char
    n += more
    gap = false
  }
  if (n === 0) return `Player-${id + 1}`
  return clean
}

function session_is_space(c: number): boolean {
  return (c >= 0x09 && c <= 0x0d) || c === 0x20 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a)
    || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000
}

function session_is_unfit(c: number): boolean {
  return c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x061c || c === 0x200b || c === 0x200e || c === 0x200f
    || (c >= 0x202a && c <= 0x202e) || c === 0x2060 || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff
}

/**
 * Attaches `conn`. A reloaded page numbers its inputs from the start again, so only what this connection sends counts
 * from here on.
 */
function world_resume(p: Player, conn: number, name: string): void {
  p.conn = conn
  p.name = name
  p.gone_ticks = 0
  world_clear_inputs(p)
  p.accepted_seq = 0
  p.last_seq = 0
}

/** The smallest id nobody has. */
function world_free_id(w: World): number | null {
  for (let id = 0; id < SESSION_MAX_PLAYERS; id++) {
    if (world_index(w, id) === null) return id
  }
  return null
}

/**
 * Whoever arrives while the round is on is in it, on a spawn of the lobby room, if `world_admits` them. Else they watch
 * until the next lobby.
 */
function world_join(w: World, conn: number, id: number, token: Uint8Array, browser: Uint8Array, name: string): void {
  const late = w.round.phase === 'Round' || w.round.phase === 'Results'
  const inside = world_admits(w, token, browser)
  const st: PlayerState = {
    pos: world_free_spawn(w, id), yaw: 0, pitch: 0, stamina: 1,
    winded: false, crouched: false, sprinting: false, flashlight: false,
  }
  w.players.push({
    id, conn, token, browser, name, st,
    outcome: inside ? 'Inside' : late ? 'Spectating' : 'InLobby',
    seconds_left: 0, hold: 0, silent: 0, queue: [], accepted_seq: 0, last_seq: 0, last_view: w.tick, gone_ticks: 0,
    interact_held: false, press_owed: false, struggle_down: false, grabs: 0, held: null,
    immune: 0, arrived: false, arriving: inside ? WORLD_ARRIVING_TICKS : 0, allowance: WORLD_ALLOWANCE,
    signal_messages: SIGNAL_BURST, signal_bytes: SIGNAL_BURST_BYTES, signal_tick: w.tick,
  })
}

/** The first spawn point, from `id`'s own on, that nobody stands on; `id`'s own if there is none. */
function world_free_spawn(w: World, id: number): Vec2 {
  const n = w.map.spawns.length
  for (let k = 0; k < n; k++) {
    const spot = at(w.map.spawns, (id + k) % n)
    let free = true
    for (const p of w.players) {
      if (dist(p.st.pos, spot) < SESSION_ELBOW_ROOM) free = false
    }
    if (free) return spot
  }
  return world_spawn_point(w.map, id)
}

/** Welcome, roster and map for the newcomer; the new roster for everyone else. */
function world_greet(w: World, conn: number, id: number, out: Outbound[]): void {
  const welcome = new Bytes()
  encode_welcome(welcome, {
    ver: SESSION_VERSION, player_id: id, tick: w.tick, tick_hz: SESSION_TICK_HZ, snap_hz: SESSION_SNAP_HZ,
    phase: phase_wire(w.round.phase), seed_lo: Number(BigInt.asUintN(32, w.map.seed)),
    flicker_seed: Number(BigInt.asUintN(32, world_derive(w.seed, WORLD_FLICKER))),
  })
  world_send(conn, welcome, out)
  world_broadcast(w, world_roster(w), out)
  const parts: Bytes[] = []
  encode_map_data(w.map, parts)
  for (const part of parts) world_send(conn, part, out)
}
