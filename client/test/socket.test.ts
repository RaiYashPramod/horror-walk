import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION, type ServerMsg } from '../src/net/codec'
import { GameSocket, type SocketStatus, type WsLike } from '../src/net/socket'
import { ManualClock, TICK_MS } from './fakeNet'

// The browser's WebSocket must fit the interface; checked by the compiler only.
export const browserWs = (url: string): WsLike => new WebSocket(url)

class FakeWs implements WsLike {
  binaryType = 'blob'
  onopen: WsLike['onopen'] = null
  onmessage: WsLike['onmessage'] = null
  onclose: WsLike['onclose'] = null
  onerror: WsLike['onerror'] = null
  readonly sent: Uint8Array[] = []
  closed = false
  constructor(readonly url: string) {}
  send(d: ArrayBufferView) {
    this.sent.push(new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice())
  }
  close() {
    this.closed = true
  }
  open() {
    this.onopen?.({})
  }
  drop(code = 1006) {
    this.onerror?.({})
    this.onclose?.({ code })
  }
  deliver(bytes: Uint8Array) {
    this.onmessage?.({ data: bytes.slice().buffer })
  }
  types() {
    return this.sent.map((b) => b[0])
  }
}

const HELLO = 1, INPUT = 2, PING = 3
const token = Uint8Array.from({ length: 16 }, (_, i) => i + 1)
const browser = Uint8Array.from({ length: 16 }, (_, i) => i + 101)
const inp = { seq: 1, viewTick: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 }

function welcome(ver = PROTOCOL_VERSION) {
  const b = new Uint8Array(18)
  b.set([0x81, ver, 2])
  return b
}
function pong(nonce: number, clientMs: number, serverMs: number) {
  const b = new Uint8Array(17)
  const v = new DataView(b.buffer)
  v.setUint8(0, 0x85)
  ;[nonce, clientMs, serverMs, Math.floor(serverMs / TICK_MS)].forEach((n, i) => v.setUint32(1 + i * 4, n, true))
  return b
}

function setup(makeFails: (attempt: number) => boolean = () => false) {
  const clock = new ManualClock()
  const sockets: FakeWs[] = []
  let attempts = 0
  const statuses: SocketStatus[] = []
  const messages: ServerMsg[] = []
  const socket = new GameSocket({
    url: 'ws://mall/ws', token, browser, name: 'bob', now: () => clock.now, setTimer: clock.setTimer,
    makeWs: (url) => {
      if (makeFails(attempts++)) throw new Error('no sockets left')
      const ws = new FakeWs(url)
      sockets.push(ws)
      return ws
    },
  })
  socket.onStatus = (s) => statuses.push(s)
  socket.onMessage = (m) => messages.push(m)
  return { clock, sockets, statuses, messages, socket, ws: () => sockets.at(-1)! }
}

describe('GameSocket', () => {
  it('sends Hello first, even when the status handler sends at once', () => {
    const t = setup()
    expect(t.socket.status).toBe('connecting')
    expect(t.ws().url).toBe('ws://mall/ws')
    expect(t.ws().binaryType).toBe('arraybuffer')
    t.socket.onStatus = (s) => {
      if (s === 'open') t.socket.send({ t: 'start' })
    }
    t.ws().open()
    expect(t.ws().types()).toEqual([HELLO, 4])
    expect([...t.ws().sent[0]!]).toEqual([1, PROTOCOL_VERSION, ...token, ...browser, 3, 98, 111, 98])
  })

  it('drops sends without throwing unless open', () => {
    const t = setup()
    t.socket.send({ t: 'start' })
    t.ws().open()
    t.ws().drop()
    t.socket.send({ t: 'input', inp })
    t.socket.close()
    t.socket.send({ t: 'input', inp })
    expect(t.ws().types()).toEqual([HELLO])
  })

  it('delivers decoded messages and ignores text and unknown ones', () => {
    const t = setup()
    t.ws().open()
    t.ws().deliver(welcome())
    t.ws().deliver(Uint8Array.of(0xff, 1))
    t.ws().onmessage?.({ data: 'hi' })
    expect(t.messages.map((m) => m.t)).toEqual(['welcome'])
  })

  it('retries after 0.5, 1, 2, 4, 4 s with the same token', () => {
    const t = setup()
    t.ws().open()
    t.ws().deliver(welcome())
    t.ws().drop()
    expect(t.statuses).toEqual(['open', 'reconnecting'])
    for (const [i, wait] of [500, 1000, 2000, 4000, 4000].entries()) {
      t.clock.advance(wait - 1)
      expect(t.sockets).toHaveLength(i + 1)
      t.clock.advance(1)
      expect(t.sockets).toHaveLength(i + 2)
      if (wait !== 4000) t.ws().drop()
      else if (i === 3) {
        // Opening alone does not reset the wait: a server that accepts and hangs up is not hammered.
        t.ws().open()
        t.ws().drop()
      }
    }
    expect(t.statuses).toEqual(['open', 'reconnecting', 'open', 'reconnecting'])
    t.ws().open()
    expect(t.ws().sent[0]).toEqual(t.sockets[0]!.sent[0])
    t.ws().deliver(welcome())
    t.ws().drop()
    t.clock.advance(500)
    expect(t.sockets).toHaveLength(7)
  })

  it('retries when the first connection fails', () => {
    const t = setup()
    t.ws().drop()
    expect(t.statuses).toEqual(['reconnecting'])
    t.clock.advance(500)
    expect(t.sockets).toHaveLength(2)
  })

  it('does not replay inputs from before or during the gap', () => {
    const t = setup()
    t.ws().open()
    t.ws().deliver(welcome())
    t.socket.send({ t: 'input', inp })
    t.ws().drop()
    for (let seq = 2; seq < 10; seq++) t.socket.send({ t: 'input', inp: { ...inp, seq } })
    t.clock.advance(500)
    t.ws().open()
    t.ws().deliver(welcome())
    t.socket.send({ t: 'input', inp: { ...inp, seq: 10 } })
    const inputs = t.ws().sent.filter((b) => b[0] === INPUT)
    expect(inputs.map((b) => b[1])).toEqual([10])
  })

  it('ignores a dead connection', () => {
    const t = setup()
    const old = t.ws()
    old.open()
    const { onmessage, onclose } = old
    old.drop()
    t.clock.advance(500)
    t.ws().open()
    onmessage?.({ data: welcome().buffer })
    onclose?.({ code: 1006 })
    expect(t.messages).toEqual([])
    expect(t.socket.status).toBe('open')
  })

  it.each([
    ['Reject', Uint8Array.of(0x87, 1), ['reject']],
    ['a Welcome of another version', welcome(1), []],
  ])('stops for good on %s', (_, bytes, seen) => {
    const t = setup()
    t.ws().open()
    t.ws().deliver(bytes)
    expect(t.messages.map((m) => m.t)).toEqual(seen)
    expect(t.statuses).toEqual(['open', 'rejected'])
    expect(t.ws().closed).toBe(true)
    t.ws().drop()
    t.clock.advance(60_000)
    expect(t.sockets).toHaveLength(1)
    expect(t.statuses).toEqual(['open', 'rejected'])
  })

  it('stops for good when another connection takes over the session', () => {
    const t = setup()
    const reasons: unknown[] = []
    t.socket.onStatus = (s) => reasons.push([s, t.socket.closeReason])
    t.ws().open()
    t.ws().deliver(welcome())
    t.ws().drop(4001)
    expect(reasons).toEqual([['open', null], ['closed', 'takenOver']])
    t.clock.advance(3_600_000)
    expect(t.sockets).toHaveLength(1)
    expect(t.socket.status).toBe('closed')
  })

  it.each([1000, 1006, 1008, 1011])('reconnects after close code %i', (code) => {
    const t = setup()
    t.ws().open()
    t.ws().drop(code)
    expect([t.socket.status, t.socket.closeReason]).toEqual(['reconnecting', 'lost'])
    t.clock.advance(500)
    expect(t.sockets).toHaveLength(2)
    t.ws().open()
    expect([t.socket.status, t.socket.closeReason]).toEqual(['open', null])
  })

  it('ignores the takeover of its own abandoned connection', () => {
    const t = setup()
    t.ws().open()
    const { onclose } = t.ws()
    t.clock.advance(5500)
    t.ws().open()
    onclose?.({ code: 4001 })
    expect(t.socket.status).toBe('open')
  })

  it('gives rejected as the reason after Reject and none after close', () => {
    const t = setup()
    t.ws().open()
    t.ws().deliver(Uint8Array.of(0x87, 1))
    expect(t.socket.closeReason).toBe('rejected')
    t.socket.close()
    expect(t.socket.closeReason).toBeNull()
  })

  it('tries again after a refusal when asked to, and only then', () => {
    const { socket, sockets, statuses, ws, clock } = setup((attempt) => attempt === 2)
    socket.reopen()
    expect(sockets).toHaveLength(1)
    ws().open()
    ws().deliver(new Uint8Array([0x87, 1]))
    expect(socket.status).toBe('rejected')
    clock.advance(60_000)
    expect(sockets).toHaveLength(1)
    socket.reopen()
    expect(statuses.at(-1)).toBe('connecting')
    expect(socket.closeReason).toBeNull()
    ws().open()
    expect(ws().types()).toEqual([HELLO])
    ws().deliver(new Uint8Array([0x87, 1]))
    // The third attempt throws, and is then retried like any lost connection.
    socket.reopen()
    expect(socket.status).toBe('reconnecting')
    socket.close()
    socket.reopen()
    expect(socket.status).toBe('closed')
  })

  it('stops for good on close, also while waiting to retry', () => {
    for (const drop of [false, true]) {
      const t = setup()
      t.ws().open()
      if (drop) t.ws().drop()
      t.socket.close()
      expect(t.statuses.at(-1)).toBe('closed')
      t.clock.advance(60_000)
      expect(t.sockets).toHaveLength(1)
      expect(t.ws().closed).toBe(!drop)
    }
  })

  it('pings every second and syncs the clock from the pongs', () => {
    const t = setup()
    t.clock.advance(12.7)
    t.ws().open()
    t.ws().deliver(welcome())
    for (let i = 0; i < 3; i++) {
      const pings = t.ws().sent.filter((b) => b[0] === PING)
      expect(pings).toHaveLength(i + 1)
      const v = new DataView(pings[i]!.buffer)
      t.clock.advance(100)
      t.ws().deliver(pong(v.getUint32(1, true), v.getUint32(5, true), t.clock.now + 5000 - 50))
      t.clock.advance(900)
    }
    const { clock } = t.socket
    expect(clock.synced).toBe(true)
    expect(Math.abs(clock.rttMs - 100)).toBeLessThanOrEqual(1)
    expect(Math.abs(clock.serverTickAt(t.clock.now) - (t.clock.now + 5000) / TICK_MS)).toBeLessThanOrEqual(1.1)
  })

  it('stays closed when the handler closes on Reject', () => {
    const t = setup()
    t.socket.onMessage = () => t.socket.close()
    t.ws().open()
    t.ws().deliver(Uint8Array.of(0x87, 1))
    expect(t.statuses).toEqual(['open', 'closed'])
  })

  it('counts a makeWs that throws on a retry as a failed attempt', () => {
    const t = setup((attempt) => attempt === 1 || attempt === 2)
    t.ws().drop()
    t.clock.advance(500 + 1000 + 1999)
    expect(t.sockets).toHaveLength(1)
    t.clock.advance(1)
    expect(t.sockets).toHaveLength(2)
    t.ws().open()
    expect(t.statuses).toEqual(['reconnecting', 'open'])
  })

  it('reconnects when an open connection has been silent for 5 s', () => {
    const t = setup()
    t.ws().open()
    t.ws().deliver(welcome())
    t.clock.advance(3000)
    // Any message counts, even one this client does not know.
    t.ws().deliver(Uint8Array.of(0xff))
    t.clock.advance(4999)
    expect(t.socket.status).toBe('open')
    t.clock.advance(1)
    expect(t.statuses).toEqual(['open', 'reconnecting'])
    expect(t.ws().closed).toBe(true)
    // The close event of the abandoned connection must not start a second retry.
    t.ws().drop()
    t.clock.advance(500)
    expect(t.sockets).toHaveLength(2)
    t.ws().open()
    expect(t.ws().sent[0]).toEqual(t.sockets[0]!.sent[0])
    t.clock.advance(4999)
    expect(t.socket.status).toBe('open')
    expect(t.sockets).toHaveLength(2)
  })

  it('does not watch a connection that is closed for good', () => {
    const t = setup()
    t.ws().open()
    t.socket.close()
    t.clock.advance(20_000)
    expect(t.statuses).toEqual(['open', 'closed'])
  })

  it('gives up a connection of no use when told to, and tries again in 4 s', () => {
    const t = setup()
    t.ws().open()
    t.ws().deliver(welcome())
    const first = t.ws()
    t.socket.onMessage = () => t.socket.reconnect()
    first.deliver(pong(1, 0, 0))
    expect([first.closed, t.socket.status, t.socket.closeReason]).toEqual([true, 'reconnecting', 'lost'])
    t.socket.reconnect()
    first.drop()
    t.clock.advance(3999)
    expect(t.sockets).toHaveLength(1)
    t.clock.advance(1)
    expect(t.sockets).toHaveLength(2)
    t.ws().open()
    expect(t.socket.status).toBe('open')
  })

  it('runs one ping loop per connection', () => {
    const t = setup()
    t.ws().open()
    t.ws().deliver(welcome())
    t.ws().drop()
    t.clock.advance(500)
    t.ws().open()
    t.ws().deliver(welcome())
    expect(t.socket.clock.synced).toBe(false)
    t.clock.advance(3000)
    expect(t.sockets[0]!.types().filter((x) => x === PING)).toHaveLength(1)
    expect(t.ws().types().filter((x) => x === PING)).toHaveLength(4)
  })
})
