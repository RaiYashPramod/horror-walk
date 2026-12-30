import { describe, expect, it } from 'vitest'
import doc from '@shared/protocol.md?raw'
import {
  decodeServer, encodeClient, pitchToRad, yawToRad,
  MAX_SIGNAL, PF_ALIVE, PF_CAUGHT, PF_CONNECTED, PF_HELD, PF_CROUCHED, PF_ESCAPED, PF_FLASHLIGHT, PF_SPRINTING,
  type ClientMsg, type ServerMsg,
} from '../src/net/codec'
import { MallMap } from '../src/sim/map'
import type { Input } from '../src/sim/types'

const fail = (): never => {
  throw new Error('not a map')
}
const hex = (s: string) => Uint8Array.from(s.replace(/\s/g, '').match(/../g) ?? [], (b) => parseInt(b, 16))

/** `## Examples`: a `**Name** …` paragraph, then 4-space indented hex lines; prose after 2+ spaces. */
function parseExamples(md: string) {
  const out: { name: string; lines: string[] }[] = []
  for (const line of md.split('## Examples')[1].split(/\r?\n/)) {
    const title = /^\*\*(\w+)\*\*/.exec(line)
    if (title) out.push({ name: title[1], lines: [] })
    else if (line.startsWith('    ')) out.at(-1)!.lines.push(line.trim().split(/\s{2,}/)[0])
  }
  // Event lists one message per line; every other block is a single message.
  return out.flatMap(({ name, lines }) =>
    name === 'Event'
      ? lines.map((l, i) => ({ key: `Event ${i + 1}`, bytes: hex(l) }))
      : [{ key: name, bytes: hex(lines.join('')) }])
}

const examples = parseExamples(doc)
const keys = examples.map((e, i) =>
  examples.findIndex((o) => o.key === e.key) === i ? e.key : `${e.key} (empty)`)

/**
 * The header is 19 bytes with `needed` after `breakers`. A document whose Snapshot examples are from before that byte
 * was added says 18: they get it put in here, and this does nothing once the document has it.
 */
const NEEDED = 3
const lacksNeeded = doc.includes('| Header: the type byte through `n` | 18 |')
const example = (key: string): Uint8Array => {
  const { bytes } = examples[keys.indexOf(key)]
  return lacksNeeded && key.startsWith('Snapshot') ? Uint8Array.of(...bytes.subarray(0, 10), NEEDED, ...bytes.subarray(10)) : bytes
}

const token = Uint8Array.from({ length: 16 }, (_, i) => i)
const browser = Uint8Array.from({ length: 16 }, (_, i) => 0xf0 + i)
const inp: Input = { seq: 42, viewTick: 16, mx: 127, mz: -127, yaw: 16384, pitch: -4096, buttons: 1 | 4 }

const clientCases: Record<string, ClientMsg> = {
  Hello: { t: 'hello', token, browser, name: 'bob' },
  Input: { t: 'input', inp },
  Ping: { t: 'ping', nonce: 7, clientMs: 1000 },
  Start: { t: 'start' },
  Signal: { t: 'signal', to: 2, data: Uint8Array.of(0x68, 0x69) },
}

const header = { tick: 300, phase: 2, timeLeftS: 479, lightStage: 0, ackSeq: 42, stamina: 1 }
/** Whatever the document's own examples say, if they say it. */
const neededIn = (key: string) => example(key)[10]

const serverCases: Record<string, ServerMsg> = {
  Welcome: {
    t: 'welcome', ver: 3, playerId: 2, tick: 300, tickHz: 30, snapHz: 15, phase: 0, seedLo: 1,
    flickerSeed: 0xdeadbeef,
  },
  Snapshot: {
    t: 'snapshot',
    snap: {
      ...header, breakers: 0b101, needed: neededIn('Snapshot'), doors: { gate: true, exit: false }, hold: 30,
      players: [{
        id: 0, flags: PF_ALIVE | PF_FLASHLIGHT | PF_CONNECTED | PF_HELD, floor: 0, x: 1.5, z: -2.5,
        yaw: 16384, pitch: -4096, grabs: 1, struggle: 127 / 255, struggleLeft: 90 / 120,
      }],
      entity: { state: 5, floor: 0, x: 10, z: -10, yaw: 32768, feeding: true },
    },
  },
  'Snapshot (empty)': { t: 'snapshot', snap: { ...header, breakers: 0, needed: neededIn('Snapshot (empty)'), doors: { gate: false, exit: false }, hold: 0, players: [], entity: null } },
  'Event 1': { t: 'event', ev: { kind: 'caught', player: 2 } },
  'Event 2': { t: 'event', ev: { kind: 'escaped', player: 1, secondsLeft: 75 } },
  'Event 3': { t: 'event', ev: { kind: 'breakerThrown', breaker: 2, player: 0 } },
  'Event 4': { t: 'event', ev: { kind: 'exitOpen' } },
  'Event 5': { t: 'event', ev: { kind: 'lightsFail', stage: 1 } },
  'Event 7': { t: 'event', ev: { kind: 'joined', player: 3 } },
  'Event 6': { t: 'event', ev: { kind: 'countdown', seconds: 5 } },
  Roster: { t: 'roster', players: [{ id: 0, name: 'ana' }, { id: 1, name: 'bo' }] },
  Pong: { t: 'pong', nonce: 7, clientMs: 1000, serverMs: 5000, tick: 300 },
  Results: {
    t: 'results',
    rows: [{ id: 0, outcome: 2, secondsLeft: 75 }, { id: 1, outcome: 3, secondsLeft: 0 }],
    teamScore: 175,
  },
  Reject: { t: 'reject', reason: 2 },
  // Not empty, but the second of its name: the first is the client's.
  'Signal (empty)': { t: 'signal', from: 0, data: Uint8Array.of(0x68, 0x69) },
  MapData: {
    t: 'mapData',
    data: {
      part: 0, parts: 1,
      head: { seed: [0x89abcdef, 0x01234567], w: 4, h: 3, rooms: [{ id: 0, kind: 1, c: 1, r: 1, w: 2, h: 1 }] },
      runs: hex('0523 0142 012e 0223 0145 0223'),
    },
  },
}

const serverExamples = Object.keys(serverCases).map((k) => [k, example(k)] as const)

describe('protocol.md examples', () => {
  it('are all covered by a case', () => {
    expect(keys.slice().sort()).toEqual([...Object.keys(clientCases), ...Object.keys(serverCases)].sort())
  })

  it.each(Object.entries(clientCases))('encodes %s', (key, msg) => {
    expect(encodeClient(msg)).toEqual(example(key))
  })

  it.each(Object.entries(serverCases))('decodes %s', (key, msg) => {
    expect(decodeServer(example(key))).toEqual(msg)
  })

  it('has a map of the size, the breaker and the exit that the document says', () => {
    const m = decodeServer(example('MapData'))
    const map = MallMap.fromMapData([m?.t === 'mapData' ? m.data : fail()])
    expect([map.w, map.h, map.seed]).toEqual([4, 3, 0x89abcdef])
    expect(Array.from({ length: 3 }, (_, r) => Array.from({ length: 4 }, (_, c) => map.kindAt(c, r)).join(''))).toEqual(['####', '#B.#', '#E##'])
    expect(map.breakers).toEqual([{ x: 0.75, z: 0.75 }])
    expect(map.exitCells).toEqual([{ c: 1, r: 2 }])
  })

  it('exports the player flag bits', () => {
    expect([PF_ALIVE, PF_CROUCHED, PF_SPRINTING, PF_FLASHLIGHT, PF_ESCAPED, PF_CAUGHT, PF_CONNECTED])
      .toEqual([1, 2, 4, 8, 16, 32, 64])
  })
})

/** mulberry32; returns an integer in [0, n). */
function rng(seed: number) {
  return (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n)
  }
}

function expectSafe(bytes: Uint8Array) {
  let msg: unknown
  expect(() => (msg = decodeServer(bytes))).not.toThrow()
  expect(typeof msg).toBe('object') // a message or null, never undefined
}

/** Offsets of the count, length and presence bytes in a valid server message. */
function countFields(key: string, bytes: Uint8Array): number[] {
  if (key.startsWith('Snapshot')) return [18, 19 + bytes[18] * 11]
  if (key === 'Roster') {
    const at = [1]
    for (let p = 2; p < bytes.length; p += 2 + bytes[p + 1]) at.push(p + 1)
    return at
  }
  if (key === 'MapData') return [1, 2, 15]
  return key === 'Results' || key.startsWith('Event') ? [1] : []
}

describe('decodeServer on bad input', () => {
  // A Signal has no length of its own, and a map that is cut short is still a MapData: it has to be noticed, not dropped. See mapAssembler.test.ts.
  it.each(serverExamples.filter(([key]) => key !== 'MapData' && !key.startsWith('Signal')))('rejects every prefix of %s and a trailing byte', (_, bytes) => {
    for (let n = 0; n < bytes.length; n++) expect(decodeServer(bytes.subarray(0, n))).toBeNull()
    expect(decodeServer(Uint8Array.of(...bytes, 0))).toBeNull()
  })

  it('rejects unknown types and event kinds', () => {
    for (const s of ['00', '01', '80', '88', '89', '8901', '8a', 'ff', '8300 00', '8308 00', '8304 00']) {
      expect(decodeServer(hex(s))).toBeNull()
    }
  })

  it('rejects a snapshot that claims 200 players', () => {
    const bytes = example('Snapshot').slice()
    bytes[18] = 200
    expect(decodeServer(bytes)).toBeNull()
  })

  it('rejects a roster name that is not UTF-8', () => {
    expect(decodeServer(hex('84 01 00 01 ff'))).toBeNull()
  })

  it('never throws on 5000 random buffers', () => {
    const rand = rng(1)
    // Known server types plus unknown ones, chosen independently of the iteration.
    const types = [0x81, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x89, 0x00, 0x04, 0x80, 0x88, 0xff]
    const forced = new Set<number>()
    const lengths = new Set<number>()
    for (let i = 0; i < 5000; i++) {
      const bytes = Uint8Array.from({ length: rand(64) }, () => rand(256))
      if (bytes.length && rand(4)) {
        bytes[0] = types[rand(types.length)]
        forced.add(bytes[0])
      }
      lengths.add(bytes.length)
      expectSafe(bytes)
    }
    expect(forced.size).toBe(types.length)
    expect(lengths.size).toBeGreaterThanOrEqual(50)
  })

  it.each(serverExamples)('never throws on mutants of %s', (key, bytes) => {
    const rand = rng(2)
    const counts = countFields(key, bytes)
    const distinct = new Set<string>()
    const check = (mutant: Uint8Array) => {
      distinct.add(mutant.join())
      expectSafe(mutant)
    }
    for (let i = 0; i < 300; i++) {
      // Overwrite 1-2 bytes, half the time aiming at a count or length field.
      const mutant = bytes.slice()
      for (let k = 1 + rand(2); k > 0; k--) {
        const at = counts.length && rand(2) ? counts[rand(counts.length)] : rand(mutant.length)
        mutant[at] = rand(256)
      }
      check(mutant)
      // Truncate, or extend with random bytes; sometimes with a corrupted count too.
      const resized = new Uint8Array(rand(2) ? rand(bytes.length) : bytes.length + 1 + rand(32))
      for (let at = 0; at < resized.length; at++) resized[at] = at < bytes.length ? bytes[at] : rand(256)
      if (counts.length && rand(2)) resized[counts[rand(counts.length)]] = rand(256)
      check(resized)
    }
    // Two-byte messages have few possible mutants, so the floor is modest.
    expect(distinct.size).toBeGreaterThanOrEqual(150)
  })

  it('decodes several players at the 14-byte stride, with and without the entity', () => {
    const head = '82 2c010000 02 df01 00 02 02 02 3c 2a000000 ff 03'
    const players = [
      '01 03 00 9001 2003 0100 0200 00 00 00',
      '02 14 01 70fe e0fc 0080 00c0 02 00 00',
      '03 e0 02 ff7f 0080 ffff ff3f 01 ff 78',
    ].join(' ')
    const expected = {
      ...header, breakers: 2, needed: 2, doors: { gate: false, exit: true }, hold: 60,
      players: [
        { id: 1, flags: 3, floor: 0, x: 1, z: 2, yaw: 1, pitch: 2, grabs: 0, struggle: 0, struggleLeft: 0 },
        { id: 2, flags: 20, floor: 1, x: -1, z: -2, yaw: 32768, pitch: -16384, grabs: 2, struggle: 0, struggleLeft: 0 },
        { id: 3, flags: 224, floor: 2, x: 81.9175, z: -81.92, yaw: 65535, pitch: 16383, grabs: 1, struggle: 1, struggleLeft: 1 },
      ],
    }
    expect(decodeServer(hex(`${head} ${players} 01 04 02 b004 50fb 3412`))).toEqual({
      t: 'snapshot', snap: { ...expected, entity: { state: 4, floor: 2, x: 3, z: -3, yaw: 0x1234, feeding: false } },
    })
    expect(decodeServer(hex(`${head} ${players} 00`))).toEqual({ t: 'snapshot', snap: { ...expected, entity: null } })
  })

  it('takes a state or an outcome it does not know for the nearest it does', () => {
    const bytes = example('Snapshot').slice()
    bytes[bytes.length - 8] = 9
    const snap = decodeServer(bytes)
    expect(snap?.t === 'snapshot' && snap.snap.entity?.state).toBe(1)
    const results = decodeServer(hex('86 01 00 05 0000 0000'))
    expect(results?.t === 'results' && results.rows[0].outcome).toBe(4)
  })

  it('reads from a view into a larger buffer', () => {
    const bytes = example('Snapshot')
    const big = new Uint8Array(bytes.length + 6)
    big.set(bytes, 3)
    expect(decodeServer(big.subarray(3, 3 + bytes.length))).toEqual(serverCases.Snapshot)
  })

  it('returns runs that do not alias the input', () => {
    const bytes = example('MapData').slice()
    const msg = decodeServer(bytes)
    bytes.fill(0)
    expect(msg).toEqual(serverCases.MapData)
  })
})

describe('value conversions', () => {
  const snapshotWith = (stamina: number) => {
    const bytes = example('Snapshot (empty)').slice()
    bytes[17] = stamina
    const msg = decodeServer(bytes)
    return msg?.t === 'snapshot' ? msg.snap.stamina : null
  }

  it('maps stamina bytes to 0..1', () => {
    expect(snapshotWith(0)).toBe(0)
    expect(snapshotWith(255)).toBe(1)
  })

  it('converts angles to radians and back', () => {
    expect(yawToRad(16384)).toBeCloseTo(Math.PI / 2)
    expect(pitchToRad(16384)).toBeCloseTo(Math.PI / 2)
    expect(pitchToRad(-16384)).toBeCloseTo(-Math.PI / 2)
    for (let v = 0; v < 65536; v += 257) {
      expect(Math.round((yawToRad(v) * 65536) / (2 * Math.PI))).toBe(v)
    }
    for (let v = -16384; v <= 16384; v += 128) {
      expect(Math.round((pitchToRad(v) * 16384) / (Math.PI / 2))).toBe(v)
    }
  })

  it('round-trips steps of 2.5 mm through metres', () => {
    const bytes = example('Snapshot').slice()
    const view = new DataView(bytes.buffer)
    for (const step of [-32768, -251, -1, 0, 1, 29, 32767]) {
      view.setInt16(22, step, true)
      const msg = decodeServer(bytes)
      expect(msg?.t === 'snapshot' && Math.round(msg.snap.players[0].x * 400)).toBe(step)
    }
  })
})

describe('encodeClient', () => {
  const nameOf = (name: string) => {
    const b = encodeClient({ t: 'hello', token, browser, name })
    expect(b.length).toBe(35 + b[34])
    return { len: b[34], text: new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(35)) }
  }

  it('counts name length in bytes', () => {
    const name = 'é'.repeat(8)
    expect(nameOf(name)).toEqual({ len: 16, text: name })
  })

  it('truncates a long name at a character boundary', () => {
    expect(nameOf('a'.repeat(17))).toEqual({ len: 16, text: 'a'.repeat(16) })
    expect(nameOf('a'.repeat(15) + 'é')).toEqual({ len: 15, text: 'a'.repeat(15) })
    expect(nameOf('a'.repeat(13) + '👻')).toEqual({ len: 13, text: 'a'.repeat(13) })
  })

  it('clamps mx, mz and pitch', () => {
    const over = encodeClient({ t: 'input', inp: { ...inp, mx: 200, mz: -128, pitch: 20000 } })
    expect(over.subarray(9, 11)).toEqual(Uint8Array.of(0x7f, 0x81))
    expect(over.subarray(13, 15)).toEqual(Uint8Array.of(0x00, 0x40))
    const under = encodeClient({ t: 'input', inp: { ...inp, pitch: -20000 } })
    expect(under.subarray(13, 15)).toEqual(Uint8Array.of(0x00, 0xc0))
  })

  it('writes into a supplied buffer, at its own offset', () => {
    const big = new Uint8Array(80).fill(0xaa)
    const out = big.subarray(5, 69)
    const written = encodeClient(clientCases.Input, out)
    expect(written).toEqual(example('Input'))
    expect(written.buffer).toBe(big.buffer)
    expect(written.byteOffset).toBe(5)
    expect(encodeClient(clientCases.Hello, out)).toEqual(example('Hello'))
    const exact = new Uint8Array(16)
    expect(encodeClient(clientCases.Input, exact)).toBe(exact)
    expect(encodeClient(clientCases.Input, exact)).toEqual(example('Input'))
  })

  it('throws rather than truncating into a buffer that is too small', () => {
    expect(() => encodeClient(clientCases.Input, new Uint8Array(15))).toThrow(RangeError)
  })
})

it('takes a Signal of the most bytes there may be, and none without any', () => {
  const data = new Uint8Array(MAX_SIGNAL).fill(7)
  expect(encodeClient({ t: 'signal', to: 3, data })).toEqual(Uint8Array.of(5, 3, ...data))
  expect(decodeServer(Uint8Array.of(0x8a, 1, ...data))).toEqual({ t: 'signal', from: 1, data })
  expect(decodeServer(Uint8Array.of(0x8a, 1))).toBeNull()
})
