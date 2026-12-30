/** The connection to the server: handshake, reconnect and the once-a-second ping. */
import { ClockSync } from './clock'
import { decodeServer, encodeClient, PROTOCOL_VERSION, type ClientMsg, type ServerMsg } from './codec'

/** The part of the browser's `WebSocket` used here. */
export interface WsLike {
  binaryType: string
  /** Must be done with the bytes when it returns; the buffer is reused. */
  send(d: ArrayBufferView<ArrayBuffer>): void
  close(): void
  onopen: ((ev: any) => void) | null
  onmessage: ((ev: any) => void) | null
  /** The event carries the WebSocket close `code`. */
  onclose: ((ev: any) => void) | null
  onerror: ((ev: any) => void) | null
}

export type SocketStatus = 'connecting' | 'open' | 'reconnecting' | 'rejected' | 'closed'

/**
 * Why there is no connection: another one took over the player, the server refused us, or it broke
 * and is being retried. Null while there is one, while first connecting, and after `close()`.
 */
export type CloseReason = 'takenOver' | 'rejected' | 'lost' | null

export interface SocketOptions {
  url: string
  makeWs: (url: string) => WsLike
  /** 16 bytes; the same token after a reconnect resumes the same player. */
  token: Uint8Array
  /** 16 bytes, the same for every tab of this browser. */
  browser: Uint8Array
  /** Read anew for every connection. */
  readonly name: string
  /** Monotonic milliseconds, such as `performance.now()`; never wall-clock time. */
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
}

const PING_MS = 1000
/** Pongs alone arrive every second, so a live connection is never silent for this long. */
const SILENCE_MS = 5000
/** Close code for a session continued elsewhere. Reconnecting would steal it back, for ever. */
const TAKEN_OVER = 4001
const RETRY_MS = [500, 1000, 2000, 4000]
const INPUT_BYTES = 16

/** Connects on construction, so the first status, `connecting`, is only seen in `status`. */
export class GameSocket {
  onMessage: (m: ServerMsg) => void = () => {}
  onStatus: (s: SocketStatus) => void = () => {}
  /** Fed by this socket's pings; starts new samples with every connection. */
  readonly clock = new ClockSync()

  private current: SocketStatus = 'connecting'
  private reason: CloseReason = null
  private ws: WsLike | null = null
  private failures = 0
  private nonce = 0
  private lastHeard = 0
  private readonly inputBuf = new Uint8Array(INPUT_BYTES)

  constructor(private readonly opts: SocketOptions) {
    this.connect()
  }

  get status(): SocketStatus {
    return this.current
  }

  /** Already up to date when `onStatus` is called. */
  get closeReason(): CloseReason {
    return this.reason
  }

  /** Dropped unless open: nothing is kept to be sent after a reconnect. */
  send(m: ClientMsg): void {
    if (this.ws && this.current === 'open') this.write(this.ws, m)
  }

  close(): void {
    this.stop('closed', null)
  }

  /** Tries once more after the server refused us, for instance because it was full. */
  reopen(): void {
    if (this.current !== 'rejected') return
    this.setStatus('connecting', null)
    try {
      this.connect()
    } catch {
      this.retry()
    }
  }

  /** Drops a connection that is of no use, and tries again in a while. */
  reconnect(): void {
    const { ws } = this
    if (!ws) return
    this.retry(RETRY_MS.at(-1))
    ws.close()
  }

  private connect(): void {
    const ws = this.opts.makeWs(this.opts.url)
    this.ws = ws
    ws.binaryType = 'arraybuffer'
    // Every handler first checks that its connection is still the current one.
    ws.onopen = () => {
      if (ws !== this.ws) return
      this.write(ws, { t: 'hello', token: this.opts.token, browser: this.opts.browser, name: this.opts.name })
      this.lastHeard = this.opts.now()
      this.watch(ws)
      this.setStatus('open', null)
    }
    ws.onmessage = (ev: { data: unknown }) => {
      if (ws !== this.ws) return
      this.lastHeard = this.opts.now()
      if (ev.data instanceof ArrayBuffer) this.receive(ws, ev.data)
    }
    ws.onclose = (ev: { code: number }) => {
      if (ws !== this.ws) return
      if (ev.code === TAKEN_OVER) this.stop('closed', 'takenOver')
      else this.retry()
    }
  }

  private write(ws: WsLike, m: ClientMsg): void {
    // The codec's buffers are never shared memory, which is all the narrower type rules out.
    ws.send(encodeClient(m, m.t === 'input' ? this.inputBuf : undefined) as Uint8Array<ArrayBuffer>)
  }

  private retry(wait = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)]!): void {
    this.ws = null
    this.opts.setTimer(() => {
      if (this.current !== 'reconnecting') return
      try {
        this.connect()
      } catch {
        // The browser refused to make a socket: one more failed attempt.
        this.retry()
      }
    }, wait)
    this.setStatus('reconnecting', 'lost')
  }

  private receive(ws: WsLike, data: ArrayBuffer): void {
    const m = decodeServer(new Uint8Array(data))
    if (!m) return
    if (m.t === 'welcome') {
      if (m.ver !== PROTOCOL_VERSION) return this.stop('rejected', 'rejected')
      this.failures = 0
      this.clock.reset()
      this.ping(ws)
    } else if (m.t === 'pong') {
      this.clock.onPong(m.nonce, m.clientMs, m.serverMs, m.tick, this.opts.now())
    }
    this.onMessage(m)
    // The handler may have closed the socket already.
    if (m.t === 'reject' && ws === this.ws) this.stop('rejected', 'rejected')
  }

  private ping(ws: WsLike): void {
    if (ws !== this.ws) return
    this.send({ t: 'ping', nonce: ++this.nonce, clientMs: Math.trunc(this.opts.now()) })
    this.opts.setTimer(() => this.ping(ws), PING_MS)
  }

  /** A phone that changes network may never be told that its connection is dead. */
  private watch(ws: WsLike): void {
    const left = this.lastHeard + SILENCE_MS - this.opts.now()
    this.opts.setTimer(() => {
      if (ws !== this.ws) return
      if (this.opts.now() - this.lastHeard < SILENCE_MS) return this.watch(ws)
      this.retry()
      ws.close()
    }, left)
  }

  /** Ends the connection; only `reopen` can start another. */
  private stop(status: 'rejected' | 'closed', reason: CloseReason): void {
    const { ws } = this
    this.ws = null
    ws?.close()
    this.setStatus(status, reason)
  }

  private setStatus(s: SocketStatus, reason: CloseReason): void {
    this.reason = reason
    if (s === this.current) return
    this.current = s
    this.onStatus(s)
  }
}
