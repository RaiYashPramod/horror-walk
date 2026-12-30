// Passing on what players' browsers have to tell each other to set up voice.
import { describe, expect, test } from 'vitest'
import { Bytes } from '../src/bytes.ts'
import { MAX_SIGNAL, decode_client, encode_signal } from '../src/codec.ts'
import { SESSION_VERSION, SIGNAL_BURST, SIGNAL_BURST_BYTES } from '../src/session.ts'
import type { Outbound, World } from '../src/world.ts'
import { BINARY, CONTINUATION, frame, serve, until, upgraded, type RawClient } from './net_helpers.ts'
import {
  world_test_closed, world_test_hello, world_test_join, world_test_knock, world_test_new, world_test_send, world_test_steps,
} from './world_helpers.ts'

const signal = (to: number, payload: ArrayLike<number>): Uint8Array => Uint8Array.from([5, to, ...Array.from(payload)])
/** The Signals in `out`, as `connection: bytes`. */
const signals = (out: readonly Outbound[]): [number, number[]][] =>
  out.filter((o) => o.bytes.view_of()[0] === 0x8a).map((o) => [o.conn, [...o.bytes.view_of()]])

/** Player i on connection i + 1. */
function world(n: number): World {
  const w = world_test_new()
  for (let i = 0; i < n; i++) world_test_join(w, i + 1, i + 1)
  return w
}

describe('the bytes', () => {
  test('are those of the examples in the protocol', () => {
    expect(decode_client(Uint8Array.from([5, 2, 0x68, 0x69]))).toEqual({ kind: 'Signal', to: 2, payload: Uint8Array.from([0x68, 0x69]) })
    const out = new Bytes()
    encode_signal(out, 0, Uint8Array.from([0x68, 0x69]))
    expect([...out.view_of()]).toEqual([0x8a, 0, 0x68, 0x69])
  })

  test('have a payload, of at most 16 KiB', () => {
    expect(decode_client(Uint8Array.from([5]))).toBeNull()
    expect(decode_client(Uint8Array.from([5, 1]))).toBeNull()
    expect(decode_client(signal(1, new Uint8Array(MAX_SIGNAL)))).not.toBeNull()
    expect(decode_client(signal(1, new Uint8Array(MAX_SIGNAL + 1)))).toBeNull()
  })
})

describe('the relay', () => {
  test('goes to the one named and to nobody else, under the id of whoever sent it', () => {
    const w = world(4)
    // A payload that claims to be from player 3 is only a payload.
    expect(signals(world_test_send(w, 1, signal(2, [0x8a, 3, 9])))).toEqual([[3, [0x8a, 0, 0x8a, 3, 9]]])
    expect(signals(world_test_send(w, 4, signal(0, [7])))).toEqual([[1, [0x8a, 3, 7]]])
  })

  test('drops what is for nobody, for oneself or for somebody disconnected, and says nothing', () => {
    const w = world(3)
    w.on_close(2)
    for (const to of [0, 1, 3, 4, 255]) expect(world_test_send(w, 1, signal(to, [1]))).toEqual([])
    // Back within their ten seconds, on another connection.
    world_test_knock(w, 9, 2)
    expect(signals(world_test_send(w, 1, signal(1, [1])))).toEqual([[9, [0x8a, 0, 1]]])
  })

  test('is not for whoever has not joined', () => {
    const w = world(1)
    w.on_open(5)
    const out = world_test_send(w, 5, signal(0, [1]))
    expect([signals(out), world_test_closed(out, 5)]).toEqual([[], 1008])
  })
})

describe('the limit', () => {
  const flood = (w: World, n: number, size: number): number => {
    let through = 0
    for (let i = 0; i < n; i++) through += signals(world_test_send(w, 1, signal(1, new Uint8Array(size)))).length
    return through
  }

  test('lets a burst of messages through, then one every other tick', () => {
    const w = world(2)
    expect(flood(w, 500, 10)).toBe(SIGNAL_BURST)
    expect(flood(w, 5, 10)).toBe(0)
    world_test_steps(w, 30)
    expect(flood(w, 500, 10)).toBe(15)
    world_test_steps(w, 1000)
    expect(flood(w, 500, 10)).toBe(SIGNAL_BURST)
  })

  test('counts bytes too', () => {
    const w = world(2)
    expect(flood(w, 100, MAX_SIGNAL)).toBe(SIGNAL_BURST_BYTES / MAX_SIGNAL)
    world_test_steps(w, 32)
    expect(flood(w, 100, MAX_SIGNAL)).toBe(1)
  })

  test('counts what goes nowhere, is each player\'s own and is not refilled by a new connection', () => {
    const w = world(2)
    for (let i = 0; i < SIGNAL_BURST; i++) world_test_send(w, 1, signal(3, [1]))
    expect(flood(w, 1, 1)).toBe(0)
    expect(signals(world_test_send(w, 2, signal(0, [1])))).toHaveLength(1)
    w.on_close(1)
    world_test_knock(w, 7, 1)
    expect(signals(world_test_send(w, 7, signal(1, [1])))).toHaveLength(0)
  })

  test('leaves the player in, and their inputs alone', () => {
    const w = world(2)
    flood(w, 500, 10)
    expect(w.is_joined(1)).toBe(true)
    const p = w.players[0]!
    expect([p.allowance, p.queue.length]).toEqual([4, 0])
  })
})

describe('over real sockets', () => {
  const join = async (port: number, token: number): Promise<RawClient> => {
    const c = await upgraded(port)
    c.send(frame(true, BINARY, world_test_hello(SESSION_VERSION, token, `p${token}`)))
    await until(() => c.got.includes(Buffer.from([0x82, 18, 0x81])))
    return c
  }

  test('the largest Signal arrives whole, and one byte more closes with 1009', async () => {
    const port = await serve()
    const a = await join(port, 1)
    const b = await join(port, 2)
    const payload = Uint8Array.from({ length: MAX_SIGNAL }, (_, i) => i % 251)
    a.send(frame(true, BINARY, signal(1, payload)))
    const whole = Buffer.concat([Buffer.from([0x8a, 0]), payload])
    await until(() => b.got.includes(whole))
    a.send(frame(true, BINARY, signal(1, new Uint8Array(MAX_SIGNAL + 1))))
    expect(await a.close_code()).toBe(1009)
    expect(b.ended).toBe(false)
  })

  test('no other message may be longer than 256 bytes for it', async () => {
    const port = await serve()
    for (const type of [1, 2, 3, 4]) {
      const c = await join(port, type)
      c.send(frame(false, BINARY, [type, ...new Uint8Array(200)]), frame(true, CONTINUATION, new Uint8Array(56)))
      expect(await c.close_code()).toBe(1009)
    }
  })
})
