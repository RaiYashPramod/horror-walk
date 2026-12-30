/** Wire protocol version 3; `shared/protocol.md` is the contract. All integers are little-endian. */
import type { MapDataPart, MapHead, Room } from '../sim/map'
import type { Doors, Input } from '../sim/types'

export type ClientMsg =
  /** `browser` is the same for every tab of one. */
  | { t: 'hello'; token: Uint8Array; browser: Uint8Array; name: string }
  | { t: 'input'; inp: Input }
  | { t: 'ping'; nonce: number; clientMs: number }
  | { t: 'start' }
  /** 1 to `MAX_SIGNAL` bytes for player `to`. */
  | { t: 'signal'; to: number; data: Uint8Array }

export interface PlayerSnap {
  id: number; flags: number; floor: number; x: number; z: number; yaw: number; pitch: number;
  /** How often it has had hold of them this round. */
  grabs: number
  /** 0..1 each, 0 unless they are held: how far they are with breaking free, and the time left for it. */
  struggle: number; struggleLeft: number
}
export interface EntitySnap { state: number; floor: number; x: number; z: number; yaw: number; feeding: boolean }
export interface Snapshot {
  tick: number
  phase: number
  timeLeftS: number
  lightStage: number
  /** Bit i: breaker i has been thrown. */
  breakers: number
  /** How many have to be, this round. */
  needed: number
  doors: Doors
  /** How long the recipient has been holding on to a breaker, in ticks; `HOLD_TICKS` throws it. */
  hold: number
  ackSeq: number
  /** 0..1 */
  stamina: number
  players: PlayerSnap[]
  entity: EntitySnap | null
}

export type GameEvent =
  | { kind: 'caught'; player: number }
  | { kind: 'escaped'; player: number; secondsLeft: number }
  | { kind: 'breakerThrown'; breaker: number; player: number }
  | { kind: 'exitOpen' }
  | { kind: 'lightsFail'; stage: number }
  | { kind: 'countdown'; seconds: number }
  /** Somebody new has come into the round that is on. */
  | { kind: 'joined'; player: number }

export interface RosterEntry { id: number; name: string }
/** `secondsLeft` is 0 for whoever did not escape. */
export interface ResultRow { id: number; outcome: number; secondsLeft: number }

export type ServerMsg =
  | { t: 'welcome'; ver: number; playerId: number; tick: number; tickHz: number; snapHz: number; phase: number; seedLo: number; flickerSeed: number }
  | { t: 'snapshot'; snap: Snapshot }
  | { t: 'event'; ev: GameEvent }
  | { t: 'roster'; players: RosterEntry[] }
  | { t: 'pong'; nonce: number; clientMs: number; serverMs: number; tick: number }
  | { t: 'results'; rows: ResultRow[]; teamScore: number }
  | { t: 'reject'; reason: number }
  | { t: 'mapData'; data: MapDataPart }
  | { t: 'signal'; from: number; data: Uint8Array }

/** As many as the server lets in; ids are below it. */
export const MAX_PLAYERS = 4
/** `EntitySnap.state`, of those the client tells apart. */
export const ENTITY_DORMANT = 0, ENTITY_WANDER = 1, ENTITY_HUNT = 3, ENTITY_FEEDING = 5, ENTITY_WINDED = 6, ENTITY_HOLDING = 7, ENTITY_STUNNED = 8
/** `ResultRow.outcome`, of those the client tells apart. */
export const OUTCOME_ESCAPED = 2, OUTCOME_CAUGHT = 3, OUTCOME_SPECTATING = 4

export const PF_ALIVE = 1, PF_CROUCHED = 2, PF_SPRINTING = 4, PF_FLASHLIGHT = 8, PF_ESCAPED = 16, PF_CAUGHT = 32, PF_CONNECTED = 64, PF_HELD = 128

export const yawToRad = (yaw: number): number => (yaw * 2 * Math.PI) / 65536
export const pitchToRad = (pitch: number): number => (pitch * (Math.PI / 2)) / 16384

/** A breaker is thrown by holding on to it for this many ticks. */
export const HOLD_TICKS = 60
/** A held player has this many to break free. */
export const STRUGGLE_TICKS = 120
/** Grabs in a round that one can break free of. */
export const ESCAPES = 2
/** Positions are sent in steps of 1/400 m. */
export const UNITS_PER_M = 400

export const PROTOCOL_VERSION = 3
/** The longest payload of a Signal. */
export const MAX_SIGNAL = 16384
const NAME_MAX = 16
const PITCH_MAX = 16384
const SNAPSHOT_HEADER = 19
const PLAYER_SIZE = 14
const ENTITY_SIZE = 8
/** Of the map's own header, up to its rooms. */
const MAP_HEAD_SIZE = 13
const ROOM_SIZE = 8

/** What a newer server may add is shown as the nearest thing there is; see Unknown values in the document. */
const entityState = (state: number) => (state > ENTITY_STUNNED ? ENTITY_WANDER : state)

const clamp = (v: number, max: number) => Math.max(-max, Math.min(max, v))

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const nameScratch = new Uint8Array(NAME_MAX)

// The view of the last buffer written, so reusing one `out` does not allocate per input.
let outBuf: Uint8Array | undefined
let outView: DataView

/**
 * Encodes `m` into `out` (or a new buffer) and returns exactly the bytes written, which is `out`
 * itself when the sizes match. Throws RangeError if `out` is too small.
 */
export function encodeClient(m: ClientMsg, out?: Uint8Array): Uint8Array {
  // encodeInto stops before a character that does not fit, so long names cut cleanly.
  const nameLen = m.t === 'hello' ? encoder.encodeInto(m.name, nameScratch).written : 0
  const size = m.t === 'hello' ? 35 + nameLen : m.t === 'input' ? 16 : m.t === 'ping' ? 9 : m.t === 'signal' ? 2 + m.data.length : 1
  const buf = out ?? new Uint8Array(size)
  if (buf !== outBuf) {
    outBuf = buf
    outView = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  const v = outView
  switch (m.t) {
    case 'hello':
      v.setUint8(0, 0x01)
      v.setUint8(1, PROTOCOL_VERSION)
      buf.fill(0, 2, 34)
      buf.set(m.token.subarray(0, 16), 2)
      buf.set(m.browser.subarray(0, 16), 18)
      v.setUint8(34, nameLen)
      buf.set(nameScratch.subarray(0, nameLen), 35)
      break
    case 'input': {
      const { inp } = m
      v.setUint8(0, 0x02)
      v.setUint32(1, inp.seq, true)
      v.setUint32(5, inp.viewTick, true)
      v.setInt8(9, clamp(inp.mx, 127))
      v.setInt8(10, clamp(inp.mz, 127))
      v.setUint16(11, inp.yaw, true)
      v.setInt16(13, clamp(inp.pitch, PITCH_MAX), true)
      v.setUint8(15, inp.buttons)
      break
    }
    case 'ping':
      v.setUint8(0, 0x03)
      v.setUint32(1, m.nonce, true)
      v.setUint32(5, m.clientMs, true)
      break
    case 'start':
      v.setUint8(0, 0x04)
      break
    case 'signal':
      v.setUint8(0, 0x05)
      v.setUint8(1, m.to)
      buf.set(m.data, 2)
      break
  }
  return buf.length === size ? buf : buf.subarray(0, size)
}

/** Returns null for anything that is not exactly one well-formed server message; never throws. */
export function decodeServer(bytes: Uint8Array): ServerMsg | null {
  const len = bytes.length
  if (len === 0) return null
  const v = new DataView(bytes.buffer, bytes.byteOffset, len)
  const u8 = (at: number) => v.getUint8(at)
  const u16 = (at: number) => v.getUint16(at, true)
  const u32 = (at: number) => v.getUint32(at, true)
  const metres = (at: number) => v.getInt16(at, true) / UNITS_PER_M

  switch (u8(0)) {
    case 0x81:
      if (len !== 18) return null
      return {
        t: 'welcome', ver: u8(1), playerId: u8(2), tick: u32(3), tickHz: u8(7), snapHz: u8(8),
        phase: u8(9), seedLo: u32(10), flickerSeed: u32(14),
      }

    case 0x82: {
      if (len < SNAPSHOT_HEADER) return null
      const flagsAt = SNAPSHOT_HEADER + u8(18) * PLAYER_SIZE
      if (len <= flagsAt) return null
      const entFlags = u8(flagsAt)
      const hasEntity = (entFlags & 1) !== 0
      if (len !== flagsAt + 1 + (hasEntity ? ENTITY_SIZE : 0)) return null
      const players: PlayerSnap[] = []
      for (let at = SNAPSHOT_HEADER; at < flagsAt; at += PLAYER_SIZE) {
        players.push({
          id: u8(at), flags: u8(at + 1), floor: u8(at + 2), x: metres(at + 3), z: metres(at + 5),
          yaw: u16(at + 7), pitch: v.getInt16(at + 9, true),
          grabs: u8(at + 11), struggle: u8(at + 12) / 255, struggleLeft: Math.min(u8(at + 13) / STRUGGLE_TICKS, 1),
        })
      }
      const e = flagsAt + 1
      const doors = u8(11)
      return {
        t: 'snapshot',
        snap: {
          tick: u32(1), phase: u8(5), timeLeftS: u16(6), lightStage: u8(8), breakers: u8(9), needed: u8(10),
          doors: { gate: (doors & 1) !== 0, exit: (doors & 2) !== 0 }, hold: u8(12), ackSeq: u32(13), stamina: u8(17) / 255,
          players,
          entity: hasEntity
            ? { state: entityState(u8(e)), floor: u8(e + 1), x: metres(e + 2), z: metres(e + 4), yaw: u16(e + 6), feeding: (entFlags & 2) !== 0 }
            : null,
        },
      }
    }

    case 0x83: {
      const ev = decodeEvent(v)
      return ev && { t: 'event', ev }
    }

    case 0x84: {
      if (len < 2) return null
      const players: RosterEntry[] = []
      let at = 2
      for (let i = u8(1); i > 0; i--) {
        if (len < at + 2) return null
        const end = at + 2 + u8(at + 1)
        if (len < end) return null
        try {
          players.push({ id: u8(at), name: decoder.decode(bytes.subarray(at + 2, end)) })
        } catch {
          return null
        }
        at = end
      }
      return at === len ? { t: 'roster', players } : null
    }

    case 0x85:
      if (len !== 17) return null
      return { t: 'pong', nonce: u32(1), clientMs: u32(5), serverMs: u32(9), tick: u32(13) }

    case 0x86: {
      if (len < 2 || len !== 4 + u8(1) * 4) return null
      const rows: ResultRow[] = []
      for (let at = 2; at < len - 2; at += 4) rows.push({ id: u8(at), outcome: Math.min(u8(at + 1), OUTCOME_SPECTATING), secondsLeft: u16(at + 2) })
      return { t: 'results', rows, teamScore: u16(len - 2) }
    }

    case 0x87:
      return len === 2 ? { t: 'reject', reason: u8(1) } : null

    case 0x89:
      return len < 3 ? null : { t: 'mapData', data: decodeMapPart(v, bytes) }

    case 0x8a:
      return len < 3 ? null : { t: 'signal', from: u8(1), data: bytes.slice(2) }

    default:
      return null
  }
}

/**
 * A MapData message, whether or not it makes sense: a map that cannot be used has to be noticed, not waited for, so
 * that is left to `MapAssembler` and `MallMap.fromMapData`.
 */
function decodeMapPart(v: DataView, bytes: Uint8Array): MapDataPart {
  const [part, parts] = [v.getUint8(1), v.getUint8(2)]
  const head = part === 0 ? decodeMapHead(v) : null
  return { part, parts, head, runs: bytes.slice(head ? 3 + MAP_HEAD_SIZE + head.rooms.length * ROOM_SIZE : 3) }
}

function decodeMapHead(v: DataView): MapHead | null {
  const roomsAt = 3 + MAP_HEAD_SIZE
  if (v.byteLength < roomsAt) return null
  const n = v.getUint8(roomsAt - 1)
  if (v.byteLength < roomsAt + n * ROOM_SIZE) return null
  const rooms: Room[] = []
  for (let i = 0, at = roomsAt; i < n; i++, at += ROOM_SIZE) {
    rooms.push({
      id: v.getUint8(at), kind: v.getUint8(at + 1), c: v.getUint16(at + 2, true), r: v.getUint16(at + 4, true),
      w: v.getUint8(at + 6), h: v.getUint8(at + 7),
    })
  }
  return { seed: [v.getUint32(3, true), v.getUint32(7, true)], w: v.getUint16(11, true), h: v.getUint16(13, true), rooms }
}

/** Body of an Event message (`v` starts at the type byte). */
function decodeEvent(v: DataView): GameEvent | null {
  const len = v.byteLength
  if (len < 2) return null
  const kind = v.getUint8(1)
  if (kind === 4) return len === 2 ? { kind: 'exitOpen' } : null
  if (len < 3) return null
  const a = v.getUint8(2)
  switch (kind) {
    case 1:
      return len === 3 ? { kind: 'caught', player: a } : null
    case 2:
      return len === 5 ? { kind: 'escaped', player: a, secondsLeft: v.getUint16(3, true) } : null
    case 3:
      return len === 4 ? { kind: 'breakerThrown', breaker: a, player: v.getUint8(3) } : null
    case 5:
      return len === 3 ? { kind: 'lightsFail', stage: a } : null
    case 6:
      return len === 3 ? { kind: 'countdown', seconds: a } : null
    case 7:
      return len === 3 ? { kind: 'joined', player: a } : null
    default:
      return null
  }
}
