// Binary message codec. The wire format is specified in `shared/protocol.md`; keep the two in step. First byte is the
// message type, multi-byte fields are little-endian. No client bytes can make decoding throw.
import { Bytes, Reader, str_len, to_str } from './bytes.ts'
import type { Doors, MallMap, Room } from './map.ts'
import { at, div, f, f32_clamp, f32_round, f32_to_int, trap } from './num.ts'

export const BTN_SPRINT = 1
export const BTN_CROUCH = 2
export const BTN_INTERACT = 4
export const BTN_FLASH = 8
export const BTN_STRUGGLE = 16

export const PROTOCOL_VERSION = 3
const MAX_NAME = 16
const MAX_AXIS = 127
const MAX_PITCH = 16384
const ENT_PRESENT = 1
export const ENT_FEEDING = 2
const DOOR_GATE = 1
const DOOR_EXIT = 2

/** Wire positions per metre: 2.5 mm a step. */
const UNITS_PER_M = 400
/** The longest MapData message, so that a big map goes out in pieces. */
const CODEC_MAP_PART = 16384
/** MapData counts rooms and parts, and measures a room's floor, in one byte. */
const CODEC_U8_MAX = 255

export const C_HELLO = 0x01
const C_INPUT = 0x02
const C_PING = 0x03
const C_START = 0x04
export const C_SIGNAL = 0x05

const S_WELCOME = 0x81
const S_SNAPSHOT = 0x82
const S_EVENT = 0x83
const S_ROSTER = 0x84
const S_PONG = 0x85
const S_RESULTS = 0x86
const S_REJECT = 0x87
const S_MAP_DATA = 0x89
const S_SIGNAL = 0x8a

/** The most bytes that one player may have passed on to another in one message. */
export const MAX_SIGNAL = 16384

export interface Input {
  seq: number
  /** Server tick the client was rendering when it sampled this input. */
  view_tick: number
  /** Strafe, right positive, -127..127. */
  mx: number
  /** Forward positive, -127..127. */
  mz: number
  yaw: number
  /** -16384..16384. */
  pitch: number
  buttons: number
}

export type ClientMsg =
  /** Of another version only `ver` is read, and the rest is empty. `browser` is the same for every tab of one. */
  | { kind: 'Hello'; ver: number; token: Uint8Array; browser: Uint8Array; name: string }
  | { kind: 'Input'; inp: Input }
  | { kind: 'Ping'; nonce: number; client_ms: number }
  | { kind: 'Start' }
  /** `payload` is a view of the message. */
  | { kind: 'Signal'; to: number; payload: Uint8Array }

export interface PlayerSnap {
  id: number
  flags: number
  floor: number
  x: number
  z: number
  yaw: number
  pitch: number
  /** Times the entity has had hold of them this round. */
  grabs: number
  /** 0..255: how far they have got with tearing loose, and the ticks left for it. Both 0 unless they are held. */
  struggle: number
  struggle_left: number
}

export interface EntitySnap {
  state: number
  floor: number
  x: number
  z: number
  yaw: number
}

export interface Snapshot {
  tick: number
  phase: number
  time_left_s: number
  light_stage: number
  /** Bit i = breaker i, in `MallMap.breakers` order, has been thrown. */
  breakers: number
  /** How many have to be thrown to open the exit. */
  needed: number
  /** `codec_doors` of the doors that are open. */
  doors: number
  /** The recipient's progress at a breaker, in ticks of 60; 0 when not holding. */
  hold: number
  ack_seq: number
  stamina: number
  players: PlayerSnap[]
  /** Bit 1 = feeding. Bit 0 on the wire comes from `entity`; both are clear without one. */
  ent_flags: number
  entity: EntitySnap | null
}

/** Not called `Event`: that name is taken in JavaScript. */
export type GameEvent =
  | { kind: 'Caught'; player: number }
  | { kind: 'Escaped'; player: number; seconds_left: number }
  | { kind: 'BreakerThrown'; id: number; player: number }
  | { kind: 'ExitOpen' }
  | { kind: 'LightsFail'; stage: number }
  | { kind: 'Countdown'; seconds: number }
  | { kind: 'Joined'; player: number }

export interface Welcome {
  ver: number
  player_id: number
  tick: number
  tick_hz: number
  snap_hz: number
  phase: number
  /** The low half of the map's seed. */
  seed_lo: number
  flicker_seed: number
}

export interface RosterRow {
  id: number
  name: string
}

export interface ResultRow {
  id: number
  outcome: number
  /** Round time left when they got out; 0 if they did not. */
  seconds_left: number
}

export interface Results {
  rows: ResultRow[]
  team_score: number
}

/** Metres to wire units of 1/400 m: nearest, clamped to the `i16` range, NaN -> 0. */
export function to_units(m: number): number {
  if (Number.isNaN(m)) return 0
  return f32_to_int(f32_clamp(f32_round(f(m * UNITS_PER_M)), -32768, 32767), -32768, 32767)
}

export function from_units(u: number): number {
  return f(u / UNITS_PER_M)
}

/** The Snapshot `doors` byte. */
export function codec_doors(doors: Doors): number {
  return (doors.gate ? DOOR_GATE : 0) | (doors.exit ? DOOR_EXIT : 0)
}

/** Snapshot stamina byte: 0 = empty, 255 = full. Clamped to 0..1, NaN -> 0. */
export function stamina_to_u8(s: number): number {
  if (Number.isNaN(s)) return 0
  return f32_to_int(f32_round(f(f32_clamp(s, 0, 1) * 255)), 0, 255)
}

function read_hello(r: Reader): ClientMsg | null {
  const ver = r.u8()
  if (ver === null) return null
  if (ver !== PROTOCOL_VERSION) {
    r.take(r.remaining())
    return { kind: 'Hello', ver, token: new Uint8Array(), browser: new Uint8Array(), name: '' }
  }
  const raw = r.take(32)
  if (raw === null) return null
  // Copies: `raw` is a view of the socket's buffer.
  const token = Uint8Array.from(raw.subarray(0, 16))
  const browser = Uint8Array.from(raw.subarray(16))
  const len = r.u8()
  if (len === null || len > MAX_NAME) return null
  const bytes = r.take(len)
  if (bytes === null) return null
  const name = to_str(bytes)
  if (name === null) return null
  return { kind: 'Hello', ver, token, browser, name }
}

/** Out-of-range axes and pitch are clamped rather than rejected. */
function read_input(r: Reader): ClientMsg | null {
  const seq = r.u32_le()
  const view_tick = r.u32_le()
  const mx = r.u8()
  const mz = r.u8()
  const yaw = r.u16_le()
  const pitch = r.u16_le()
  const buttons = r.u8()
  if (seq === null || view_tick === null || mx === null || mz === null || yaw === null || pitch === null
    || buttons === null) return null
  const inp: Input = {
    seq,
    view_tick,
    mx: Math.max(to_i8(mx), -MAX_AXIS),
    mz: Math.max(to_i8(mz), -MAX_AXIS),
    yaw,
    pitch: Math.min(Math.max(to_i16(pitch), -MAX_PITCH), MAX_PITCH),
    buttons,
  }
  return { kind: 'Input', inp }
}

const to_i8 = (v: number): number => (v << 24) >> 24
const to_i16 = (v: number): number => (v << 16) >> 16

function read_ping(r: Reader): ClientMsg | null {
  const nonce = r.u32_le()
  const client_ms = r.u32_le()
  if (nonce === null || client_ms === null) return null
  return { kind: 'Ping', nonce, client_ms }
}

function read_signal(r: Reader): ClientMsg | null {
  const to = r.u8()
  const size = r.remaining()
  if (to === null || size < 1 || size > MAX_SIGNAL) return null
  const payload = r.take(size)
  return payload && { kind: 'Signal', to, payload }
}

/** Null on anything malformed, including an unknown type or trailing bytes. */
export function decode_client(bytes: Uint8Array): ClientMsg | null {
  const r = new Reader(bytes)
  const kind = r.u8()
  let msg: ClientMsg | null = null
  if (kind === C_HELLO) msg = read_hello(r)
  else if (kind === C_INPUT) msg = read_input(r)
  else if (kind === C_PING) msg = read_ping(r)
  else if (kind === C_START) msg = { kind: 'Start' }
  else if (kind === C_SIGNAL) msg = read_signal(r)
  if (r.remaining() !== 0) return null
  return msg
}

export function encode_welcome(out: Bytes, w: Welcome): void {
  out.push_byte(S_WELCOME)
  out.push_byte(w.ver)
  out.push_byte(w.player_id)
  out.push_u32_le(w.tick)
  out.push_byte(w.tick_hz)
  out.push_byte(w.snap_hz)
  out.push_byte(w.phase)
  out.push_u32_le(w.seed_lo)
  out.push_u32_le(w.flicker_seed)
}

export function encode_snapshot(out: Bytes, s: Snapshot): void {
  out.push_byte(S_SNAPSHOT)
  out.push_u32_le(s.tick)
  out.push_byte(s.phase)
  out.push_u16_le(s.time_left_s)
  out.push_byte(s.light_stage)
  out.push_byte(s.breakers)
  out.push_byte(s.needed)
  out.push_byte(s.doors)
  out.push_byte(s.hold)
  out.push_u32_le(s.ack_seq)
  out.push_byte(s.stamina)
  out.push_byte(s.players.length & 0xff)
  for (const p of s.players) {
    out.push_byte(p.id)
    out.push_byte(p.flags)
    out.push_byte(p.floor)
    out.push_i16_le(p.x)
    out.push_i16_le(p.z)
    out.push_u16_le(p.yaw)
    out.push_i16_le(p.pitch)
    out.push_byte(p.grabs)
    out.push_byte(p.struggle)
    out.push_byte(p.struggle_left)
  }
  const e = s.entity
  if (e !== null) {
    out.push_byte(ENT_PRESENT | (s.ent_flags & ENT_FEEDING))
    out.push_byte(e.state)
    out.push_byte(e.floor)
    out.push_i16_le(e.x)
    out.push_i16_le(e.z)
    out.push_u16_le(e.yaw)
  } else {
    out.push_byte(0)
  }
}

export function encode_event(out: Bytes, e: GameEvent): void {
  out.push_byte(S_EVENT)
  switch (e.kind) {
    case 'Caught':
      out.push_byte(1)
      out.push_byte(e.player)
      break
    case 'Escaped':
      out.push_byte(2)
      out.push_byte(e.player)
      out.push_u16_le(e.seconds_left)
      break
    case 'BreakerThrown':
      out.push_byte(3)
      out.push_byte(e.id)
      out.push_byte(e.player)
      break
    case 'ExitOpen':
      out.push_byte(4)
      break
    case 'LightsFail':
      out.push_byte(5)
      out.push_byte(e.stage)
      break
    case 'Countdown':
      out.push_byte(6)
      out.push_byte(e.seconds)
      break
    case 'Joined':
      out.push_byte(7)
      out.push_byte(e.player)
      break
    default:
      e satisfies never
  }
}

/** Names are at most 16 bytes, as accepted by `decode_client`. */
export function encode_roster(out: Bytes, rows: readonly RosterRow[]): void {
  out.push_byte(S_ROSTER)
  out.push_byte(rows.length & 0xff)
  for (const row of rows) {
    out.push_byte(row.id)
    out.push_byte(str_len(row.name) & 0xff)
    out.push_str(row.name)
  }
}

export function encode_pong(out: Bytes, nonce: number, client_ms: number, server_ms: number, tick: number): void {
  out.push_byte(S_PONG)
  out.push_u32_le(nonce)
  out.push_u32_le(client_ms)
  out.push_u32_le(server_ms)
  out.push_u32_le(tick)
}

export function encode_results(out: Bytes, r: Results): void {
  out.push_byte(S_RESULTS)
  out.push_byte(r.rows.length & 0xff)
  for (const row of r.rows) {
    out.push_byte(row.id)
    out.push_byte(row.outcome)
    out.push_u16_le(row.seconds_left)
  }
  out.push_u16_le(r.team_score)
}

export function encode_reject(out: Bytes, reason: number): void {
  out.push_byte(S_REJECT)
  out.push_byte(reason)
}

export function encode_signal(out: Bytes, from: number, payload: Uint8Array): void {
  out.push_byte(S_SIGNAL)
  out.push_byte(from)
  out.push_bytes(payload)
}

/** The cells of `m` as `(count, kind)` pairs, row-major; a run goes on into the next row. */
function codec_map_runs(m: MallMap): Bytes {
  const runs = new Bytes()
  const cells = m.kinds.length
  let from = 0
  while (from < cells) {
    const kind = at(m.kinds, from)
    let n = 1
    while (n < CODEC_U8_MAX && from + n < cells && at(m.kinds, from + n) === kind) n += 1
    runs.push_byte(n)
    runs.push_byte(kind)
    from += n
  }
  return runs
}

/**
 * What part 0 says before its runs. Rooms past the 255th are left out and a floor wider or deeper than 255 cells is
 * reported as 255; no generated maze comes near either. `w`, `h`, `c` and `r` fit their `u16` because `parse_map` and
 * `generate_maze` keep a side to `MAX_SIDE`.
 */
function codec_map_header(m: MallMap): Bytes {
  const head = new Bytes()
  head.push_u64_le(m.seed)
  head.push_u16_le(m.w)
  head.push_u16_le(m.h)
  const n = Math.min(m.rooms.length, CODEC_U8_MAX)
  head.push_byte(n)
  for (let i = 0; i < n; i++) {
    const room: Room = at(m.rooms, i)
    head.push_byte(room.id)
    head.push_byte(room.kind)
    head.push_u16_le(room.c)
    head.push_u16_le(room.r)
    head.push_byte(Math.min(room.w, CODEC_U8_MAX))
    head.push_byte(Math.min(room.h, CODEC_U8_MAX))
  }
  return head
}

/**
 * Appends the MapData messages for `m` to `out`, one buffer each, in the order to send them. None is longer than
 * `CODEC_MAP_PART`, and no pair is split between two.
 */
export function encode_map_data(m: MallMap, out: Bytes[]): void {
  const head = codec_map_header(m)
  const runs = codec_map_runs(m)
  // Type, part and parts come first in every message; what is left is kept even, for whole pairs.
  const room = div(CODEC_MAP_PART - 3, 2) * 2
  const first = div(CODEC_MAP_PART - 3 - head.len(), 2) * 2
  const parts = runs.len() <= first ? 1 : 1 + div(runs.len() - first + room - 1, room)
  // A map of `MAX_SIDE` x `MAX_SIDE` cells with no two alike in a row makes 129.
  if (parts > CODEC_U8_MAX) trap(`a map in ${parts} parts`)
  let from = 0
  for (let part = 0; part < parts; part++) {
    const msg = new Bytes()
    msg.push_byte(S_MAP_DATA)
    msg.push_byte(part)
    msg.push_byte(parts)
    const fits = part === 0 ? first : room
    if (part === 0) msg.push_bytes(head.view_of())
    const to = Math.min(from + fits, runs.len())
    msg.push_bytes(runs.view_of().subarray(from, to))
    from = to
    out.push(msg)
  }
}
