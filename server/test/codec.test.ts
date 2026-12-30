import { describe, expect, test } from 'vitest'
import { Bytes, Reader } from '../src/bytes.ts'
import {
  BTN_CROUCH, BTN_FLASH, BTN_INTERACT, BTN_SPRINT, BTN_STRUGGLE, codec_doors, decode_client, encode_event,
  encode_map_data,
  encode_pong, encode_reject, encode_results, encode_roster, encode_snapshot, encode_welcome, from_units,
  stamina_to_u8, to_units, type ClientMsg, type EntitySnap, type GameEvent, type PlayerSnap, type Snapshot,
} from '../src/codec.ts'
import { map_from_cells, type MallMap, type Room } from '../src/map.ts'
import { generate_maze } from '../src/maze.ts'
import { Trap, at, f } from '../src/num.ts'
import { ascii, check } from './helpers.ts'

const u8 = (...bytes: number[]): Uint8Array => Uint8Array.from(bytes)

const INPUT_VECTOR = u8(0x02, 0x2A, 0, 0, 0, 0x10, 0, 0, 0, 0x7F, 0x81, 0x00, 0x40, 0x00, 0xF0, 0x05, 0)

/** A Hello with a `name_len` byte of `declared` followed by `name`. */
function hello(declared: number, name: Uint8Array): Uint8Array {
  return u8(0x01, 3, ...Array.from({ length: 16 }, (_, i) => i),
    ...Array.from({ length: 16 }, (_, i) => 0xF0 + i), declared, ...name)
}

function check_rejected(bytes: Uint8Array): void {
  expect(decode_client(bytes)).toBeNull()
}

function check_wire(out: Bytes, want: number[]): void {
  expect(out.len()).toBe(want.length)
  expect([...out.view_of()]).toEqual(want)
}

function decoded<K extends ClientMsg['kind']>(kind: K, bytes: Uint8Array): Extract<ClientMsg, { kind: K }> {
  const msg = decode_client(bytes)
  if (msg?.kind !== kind) throw new Error(`expected ${kind}, got ${msg?.kind}`)
  return msg as Extract<ClientMsg, { kind: K }>
}

test('input decodes', () => {
  const { inp } = decoded('Input', INPUT_VECTOR.subarray(0, 16))
  expect(inp).toEqual({ seq: 42, view_tick: 16, mx: 127, mz: -127, yaw: 16384, pitch: -4096, buttons: 5 })
})

test('button bits are distinct', () => {
  expect(BTN_SPRINT).toBe(1)
  expect(BTN_CROUCH).toBe(2)
  expect(BTN_INTERACT).toBe(4)
  expect(BTN_FLASH).toBe(8)
  expect(BTN_STRUGGLE).toBe(16)
})

test('hello decodes with a 3-byte name', () => {
  const { ver, token, browser, name } = decoded('Hello', hello(3, ascii('bob')))
  expect([browser[0], browser[15]]).toEqual([0xF0, 0xFF])
  expect(ver).toBe(3)
  expect(token[0]).toBe(0)
  expect(token[15]).toBe(15)
  expect(name).toBe('bob')
})

// The Hello example in `shared/protocol.md`.
test('hello wire bytes', () => {
  const want = [1, 3, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    0xF0, 0xF1, 0xF2, 0xF3, 0xF4, 0xF5, 0xF6, 0xF7, 0xF8, 0xF9, 0xFA, 0xFB, 0xFC, 0xFD, 0xFE, 0xFF, 3, 0x62, 0x6F, 0x62]
  expect([...hello(3, ascii('bob'))]).toEqual(want)
})

test('hello accepts an empty and a 16-byte name, and passes the version through', () => {
  expect(decode_client(hello(0, ascii('')))).not.toBeNull()
  expect(decode_client(hello(16, ascii('abcdefghijklmnop')))).not.toBeNull()
  const other = hello(0, ascii(''))
  other[1] = 9
  expect(decoded('Hello', other).ver).toBe(9)
})

// The session layer answers it with Reject 2, so it has to get that far.
test('a hello of an older version, which is shorter, still decodes to its version', () => {
  for (const v of [1, 2]) {
    const old = u8(1, v, ...new Uint8Array(16), 3, 0x62, 0x6F, 0x62)
    expect(decoded('Hello', old).ver).toBe(v)
    expect(decoded('Hello', u8(1, v)).ver).toBe(v)
  }
})

test('hello with name_len 17 is rejected', () => {
  check_rejected(hello(17, ascii('abcdefghijklmnopq')))
})

test('hello with invalid utf8 is rejected', () => {
  check_rejected(hello(2, u8(0xC3, 0x28)))
})

test('ping and start decode', () => {
  const { nonce, client_ms } = decoded('Ping', u8(0x03, 7, 0, 0, 0, 0xE8, 0x03, 0, 0))
  expect(nonce).toBe(7)
  expect(client_ms).toBe(1000)
  decoded('Start', u8(0x04))
})

function check_prefixes_rejected(bytes: Uint8Array): void {
  expect(decode_client(bytes)).not.toBeNull()
  for (let n = 0; n < bytes.length; n++) check_rejected(bytes.subarray(0, n))
}

test('every prefix of every valid client message decodes to None', () => {
  check_prefixes_rejected(hello(3, ascii('bob')))
  check_prefixes_rejected(INPUT_VECTOR.subarray(0, 16))
  check_prefixes_rejected(u8(0x03, 7, 0, 0, 0, 0xE8, 0x03, 0, 0))
  check_prefixes_rejected(u8(0x04))
})

test('unknown type byte decodes to None', () => {
  for (const type of [0x00, 0x05, 0x81, 0x89, 0xFF]) check_rejected(u8(type))
})

test('empty message decodes to None', () => {
  check_rejected(u8())
})

test('trailing bytes are rejected', () => {
  check_rejected(u8(0x03, 7, 0, 0, 0, 0xE8, 0x03, 0, 0, 0))
  check_rejected(u8(0x04, 0))
  check_rejected(hello(3, ascii('bobx')))
  check_rejected(INPUT_VECTOR)
})

function check_clamped(
  mx: number, mz: number, pitch: number, want_mx: number, want_mz: number, want_pitch: number,
): void {
  const { inp } = decoded('Input', u8(0x02, 1, 0, 0, 0, 1, 0, 0, 0, mx, mz, 0, 0, pitch & 0xff, pitch >> 8, 0))
  expect(inp.mx).toBe(want_mx)
  expect(inp.mz).toBe(want_mz)
  expect(inp.pitch).toBe(want_pitch)
}

test('pitch outside ±16384 and mx == -128 are clamped, not rejected', () => {
  check_clamped(0x80, 0x80, 0x7FFF, -127, -127, 16384)
  check_clamped(0x81, 0x7F, 0x8000, -127, 127, -16384)
  check_clamped(0, 0, 16385, 0, 0, 16384)
  check_clamped(0, 0, 0xC000, 0, 0, -16384)
})

/** A small random number generator. */
function random_from(seed: bigint): () => number {
  let state = seed
  return () => {
    state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n)
    return Number(state >> 33n)
  }
}

test('random fuzz bytes never trap decode_client', () => {
  const next_random = random_from(0x5EEDn)
  let accepted = 0
  for (let n = 0; n < 2000; n++) {
    const len = next_random() % 301
    const buf = Uint8Array.from({ length: len }, () => next_random() & 255)
    // Every other buffer gets a known type byte so the body decoders are exercised.
    if (n % 2 === 0 && len > 0) buf[0] = ((n / 2) % 4) + 1
    if (decode_client(buf) !== null) accepted += 1
  }
  expect(accepted).toBeLessThan(2000)
})

test('random bodies of the right length never trap decode_client', () => {
  const next_random = random_from(0xF00Dn)
  const lengths = [1, 9, 16, 19, 22, 35]
  const types = [0x04, 0x03, 0x02, 0x01, 0x01, 0x01]
  for (let n = 0; n < 3000; n++) {
    const type = at(types, n % 6)
    const length = at(lengths, n % 6)
    const buf = Uint8Array.from({ length }, (_, i) => (i === 0 ? type : next_random() & 255))
    // Make Hello's name_len agree with the body so name validation runs.
    if (type === 0x01) buf[18] = length - 19
    // Start, Ping and Input have no invalid bodies; Hello's name may not be UTF-8.
    check(decode_client(buf) !== null || type === 0x01)
  }
})

test('to_units is a 400th of a metre, rounded to the nearest, clamped, NaN -> 0', () => {
  const units = (m: number): number => to_units(f(m))
  expect(units(0.0025)).toBe(1)
  expect(units(-0.0025)).toBe(-1)
  expect(units(1.001)).toBe(400)
  expect(units(1.0019)).toBe(401)
  expect(units(-2.5)).toBe(-1000)
  expect(units(81.9)).toBe(32760)
  expect(units(81.9175)).toBe(32767)
  expect(units(-81.92)).toBe(-32768)
  expect(units(200)).toBe(32767)
  expect(units(-200)).toBe(-32768)
  expect(units(NaN)).toBe(0)
  expect(units(Infinity)).toBe(32767)
  expect(from_units(-1000)).toBe(-2.5)
  expect(from_units(32767)).toBe(f(81.9175))
})

test('doors are bit0 gate and bit1 exit', () => {
  expect(codec_doors({ gate: false, exit: false })).toBe(0)
  expect(codec_doors({ gate: true, exit: false })).toBe(1)
  expect(codec_doors({ gate: false, exit: true })).toBe(2)
  expect(codec_doors({ gate: true, exit: true })).toBe(3)
})

test('stamina_to_u8 rounds, clamps and maps NaN to 0', () => {
  expect(stamina_to_u8(0)).toBe(0)
  expect(stamina_to_u8(1)).toBe(255)
  expect(stamina_to_u8(0.5)).toBe(128)
  expect(stamina_to_u8(f(1.7))).toBe(255)
  expect(stamina_to_u8(f(-0.3))).toBe(0)
  expect(stamina_to_u8(NaN)).toBe(0)
})

function sample_player(id: number): PlayerSnap {
  return {
    id, flags: 0xC9, floor: 0, x: 600, z: -1000, yaw: 16384, pitch: -4096, grabs: 1, struggle: 127, struggle_left: 90,
  }
}

function sample_snapshot(count: number, entity: EntitySnap | null): Snapshot {
  return {
    tick: 300, phase: 2, time_left_s: 479, light_stage: 0, breakers: 5, needed: 3, doors: 1, hold: 30,
    ack_seq: 42, stamina: 255, players: Array.from({ length: count }, (_, i) => sample_player(i)), ent_flags: 2, entity,
  }
}

function sample_entity(): EntitySnap {
  return { state: 5, floor: 0, x: 4000, z: -4000, yaw: 32768 }
}

// Header 19 + 14 per player + ent_flags 1 + entity 8 (if present).
test('snapshot with 4 players is 84 bytes with the entity and 76 without', () => {
  const with_entity = new Bytes()
  encode_snapshot(with_entity, sample_snapshot(4, sample_entity()))
  expect(with_entity.len()).toBe(84)
  const without = new Bytes()
  encode_snapshot(without, sample_snapshot(4, null))
  expect(without.len()).toBe(76)
})

// The golden vectors below are the hex examples in `shared/protocol.md`.

test('welcome wire bytes', () => {
  const out = new Bytes()
  encode_welcome(out, {
    ver: 3, player_id: 2, tick: 300, tick_hz: 30, snap_hz: 15, phase: 0, seed_lo: 1, flicker_seed: 0xDEADBEEF,
  })
  check_wire(out, [0x81, 3, 2, 0x2C, 1, 0, 0, 0x1E, 0x0F, 0, 1, 0, 0, 0, 0xEF, 0xBE, 0xAD, 0xDE])
})

test('snapshot wire bytes', () => {
  const out = new Bytes()
  encode_snapshot(out, sample_snapshot(1, sample_entity()))
  check_wire(out, [
    0x82, 0x2C, 1, 0, 0, 2, 0xDF, 1, 0, 5, 3, 1, 0x1E, 0x2A, 0, 0, 0, 0xFF, 1,
    0, 0xC9, 0, 0x58, 0x02, 0x18, 0xFC, 0, 0x40, 0, 0xF0, 1, 0x7F, 0x5A,
    3,
    5, 0, 0xA0, 0x0F, 0x60, 0xF0, 0, 0x80,
  ])
})

test('snapshot without entity clears the ent_flags bits', () => {
  const out = new Bytes()
  encode_snapshot(out, { ...sample_snapshot(0, null), breakers: 0, doors: 0, hold: 0 })
  check_wire(out, [0x82, 0x2C, 1, 0, 0, 2, 0xDF, 1, 0, 0, 3, 0, 0, 0x2A, 0, 0, 0, 0xFF, 0, 0])
})

function check_event(e: GameEvent, want: number[]): void {
  const out = new Bytes()
  encode_event(out, e)
  check_wire(out, want)
}

test('event wire bytes', () => {
  check_event({ kind: 'Caught', player: 2 }, [0x83, 1, 2])
  check_event({ kind: 'Escaped', player: 1, seconds_left: 75 }, [0x83, 2, 1, 0x4B, 0])
  check_event({ kind: 'BreakerThrown', id: 2, player: 0 }, [0x83, 3, 2, 0])
  check_event({ kind: 'ExitOpen' }, [0x83, 4])
  check_event({ kind: 'LightsFail', stage: 1 }, [0x83, 5, 1])
  check_event({ kind: 'Countdown', seconds: 5 }, [0x83, 6, 5])
  check_event({ kind: 'Joined', player: 3 }, [0x83, 7, 3])
})

test('roster wire bytes', () => {
  const out = new Bytes()
  encode_roster(out, [{ id: 0, name: 'ana' }, { id: 1, name: 'bo' }])
  check_wire(out, [0x84, 2, 0, 3, 0x61, 0x6E, 0x61, 1, 2, 0x62, 0x6F])
})

test('pong wire bytes', () => {
  const out = new Bytes()
  encode_pong(out, 7, 1000, 5000, 300)
  check_wire(out, [0x85, 7, 0, 0, 0, 0xE8, 3, 0, 0, 0x88, 0x13, 0, 0, 0x2C, 1, 0, 0])
})

test('results wire bytes', () => {
  const out = new Bytes()
  const rows = [{ id: 0, outcome: 2, seconds_left: 75 }, { id: 1, outcome: 3, seconds_left: 0 }]
  encode_results(out, { rows, team_score: 175 })
  check_wire(out, [0x86, 2, 0, 2, 0x4B, 0, 1, 3, 0, 0, 0xAF, 0])
})

test('reject wire bytes', () => {
  const out = new Bytes()
  encode_reject(out, 2)
  check_wire(out, [0x87, 2])
})

// MapData.

interface CodecTestMap {
  seed: bigint
  w: number
  h: number
  rooms: Room[]
  kinds: number[]
}

function some<T>(v: T | null): T {
  if (v === null) throw new Error('the message is too short')
  return v
}

/**
 * The strict decoder of `shared/protocol.md`: parts in order, none over 16 KiB, no run of 0, no pair split, and exactly
 * `w * h` cells.
 */
function codec_test_decode_map(parts: Bytes[]): CodecTestMap {
  const m: CodecTestMap = { seed: 0n, w: 0, h: 0, rooms: [], kinds: [] }
  check(parts.length > 0)
  for (const [i, part] of parts.entries()) {
    check(part.len() <= 16384)
    const r = new Reader(part.view_of())
    check(some(r.u8()) === 0x89)
    check(some(r.u8()) === i)
    check(some(r.u8()) === parts.length)
    if (i === 0) {
      m.seed = some(r.u64_le())
      m.w = some(r.u16_le())
      m.h = some(r.u16_le())
      const count = some(r.u8())
      for (let k = 0; k < count; k++) {
        m.rooms.push({
          id: some(r.u8()), kind: some(r.u8()), c: some(r.u16_le()), r: some(r.u16_le()), w: some(r.u8()), h: some(r.u8()),
        })
      }
    }
    check(r.remaining() % 2 === 0)
    while (r.remaining() > 0) {
      const count = some(r.u8())
      const kind = some(r.u8())
      check(count >= 1)
      for (let k = 0; k < count; k++) m.kinds.push(kind)
    }
  }
  check(m.kinds.length === m.w * m.h)
  return m
}

function encoded(m: MallMap): Bytes[] {
  const parts: Bytes[] = []
  encode_map_data(m, parts)
  return parts
}

function codec_test_round_trip(m: MallMap): number {
  const parts = encoded(m)
  const got = codec_test_decode_map(parts)
  expect(got.seed).toBe(m.seed)
  expect([got.w, got.h]).toEqual([m.w, m.h])
  check(Buffer.from(got.kinds).equals(m.kinds), 'the cells differ')
  expect(got.rooms).toEqual(m.rooms)
  return parts.reduce((bytes, p) => bytes + p.len(), 0)
}

test('map data wire bytes', () => {
  const rooms = [{ id: 0, kind: 1, c: 1, r: 1, w: 2, h: 1 }]
  const parts = encoded(map_from_cells(0, 0.5, 4, 3, ascii('#####B.##E##'), rooms, 0x0123456789ABCDEFn))
  expect(parts.length).toBe(1)
  check_wire(at(parts, 0), [
    0x89, 0, 1,
    0xEF, 0xCD, 0xAB, 0x89, 0x67, 0x45, 0x23, 0x01, 4, 0, 3, 0, 1,
    0, 1, 1, 0, 1, 0, 2, 1,
    5, 0x23, 1, 0x42, 1, 0x2E, 2, 0x23, 1, 0x45, 2, 0x23,
  ])
})

/** A `side` x `side` map with no rooms in which every run is one cell long: the worst case. */
function codec_test_checkered(side: number): MallMap {
  // A row ends as the next begins unless the side is odd.
  const kind = (r: number, c: number): string =>
    side % 2 === 0 && r % 2 === 1 ? (c % 2 === 0 ? 'c' : 'l') : (r + c) % 2 === 0 ? '#' : '.'
  const kinds = Array.from({ length: side * side }, (_, i) => kind(Math.floor(i / side), i % side)).join('')
  return map_from_cells(0, 0.5, side, side, ascii(kinds), [], 9n)
}

test('a 13-block map with no two cells alike in a row takes two parts and reassembles', () => {
  const m = codec_test_checkered(104)
  // 16 bytes of header and 8184 pairs; 3 and the other 2632 pairs.
  expect(encoded(m).map((p) => p.len())).toEqual([16384, 5267])
  expect(codec_test_round_trip(m)).toBe(21651)
})

test('a map whose runs just fill one part is not given a second', () => {
  // 8184 cells, each a run of its own.
  const m = map_from_cells(0, 0.5, 1023, 8, ascii('#.'.repeat(4092)), [], 0n)
  expect(encoded(m).map((p) => p.len())).toEqual([16384])
  codec_test_round_trip(m)
})

test('a run longer than 255 cells is split, and runs span rows', () => {
  const m = map_from_cells(0, 0.5, 20, 30, ascii('.'.repeat(600)), [], 0n)
  expect([...at(encoded(m), 0).view_of().subarray(16)]).toEqual([255, 0x2E, 255, 0x2E, 90, 0x2E])
  codec_test_round_trip(m)
})

test('rooms past what the wire counts are left out, and oversize floors clamped', () => {
  const rooms = Array.from({ length: 300 }, () => ({ id: 0, kind: 2, c: 0, r: 0, w: 300, h: 1 }))
  const got = codec_test_decode_map(encoded(map_from_cells(0, 0.5, 300, 1, ascii('.'.repeat(300)), rooms, 0n)))
  expect(got.rooms.length).toBe(255)
  expect(got.rooms[0]!.w).toBe(255)
})

test('every maze of seeds 1 to 20 at each size survives the round trip', () => {
  for (const blocks of [9, 11, 13]) {
    for (let seed = 1n; seed <= 20n; seed++) {
      expect(codec_test_round_trip(generate_maze(seed, blocks))).toBeLessThanOrEqual(16384)
    }
  }
})

describe('values that do not fit', () => {
  test('a number that does not fit its field throws', () => {
    for (const x of [32768, -32769, 0.5, NaN]) {
      expect(() => encode_snapshot(new Bytes(), sample_snapshot(1, { ...sample_entity(), x }))).toThrow(Trap)
    }
    expect(() => encode_reject(new Bytes(), 256)).toThrow(Trap)
    expect(() => encode_pong(new Bytes(), 0, 0, 2 ** 32, 0)).toThrow(Trap)
  })

  test('a hello keeps nothing of the buffer it came in, which may be part of a larger one', () => {
    const pool = Buffer.concat([u8(9, 9, 9), hello(3, ascii('bob')), u8(9)])
    const { token, browser, name } = decoded('Hello', pool.subarray(3, pool.length - 1))
    pool.fill(0xFF)
    expect([...token]).toEqual(Array.from({ length: 16 }, (_, i) => i))
    expect(browser[0]).toBe(0xF0)
    expect(name).toBe('bob')
  })

  test('a byte order mark in a name is kept', () => {
    expect(decoded('Hello', hello(4, u8(0xEF, 0xBB, 0xBF, 0x61))).name).toBe('\uFEFFa')
  })
})
