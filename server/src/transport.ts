// The network, on `node:http` and `ws`: admission, deadlines, static files, the
// upgrade at `/ws`, backpressure and close codes. What happens on the sockets is queued as events, which the loop in
// `server.ts` takes once a turn. HTTP answers are written to the socket as they are: requests
// reach us in four ways (`request`, `upgrade`, `connect`, `clientError`), and only one of them has a `ServerResponse`.
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { C_SIGNAL, MAX_SIGNAL } from './codec.ts'
import { DEFAULT_ADMISSION, type Admission } from './config.ts'
import { STUN_ONLY, type IceSource } from './ice.ts'
import { LogGate, type Log } from './log.ts'
import type { GameStatus } from './status.ts'
import { open_static } from './static.ts'

/** Game connections and static file requests share these. */
export const MAX_CONNS = 64
/**
 * From accept, an HTTP request or WebSocket upgrade must be complete within this; from the upgrade, a valid Hello must
 * arrive within this; an HTTP response must make progress this often.
 */
export const NET_HANDSHAKE_NS = 10_000_000_000n
/** A joined client that sends no frame for this long is gone (they ping every second). */
export const NET_IDLE_NS = 30_000_000_000n
/**
 * How long a peer that has been sent everything has to close its side. If it were closed at once, what the peer sends
 * after that could make its system throw away a close frame it has not read yet.
 */
export const NET_LINGER_NS = 1_000_000_000n
/** A peer with more than this queued is not reading and gets dropped. */
export const MAX_OUTBOX = 1_048_576
/** Largest client message, fragmented or not, except a Signal: that has a type and a target before its payload. */
const MAX_MESSAGE = 256
const MAX_SIGNAL_MESSAGE = 2 + MAX_SIGNAL
const MAX_REQUEST_HEAD = 8192
/** With this much read from one peer in a turn, the rest waits for the next. */
const READ_CHUNK = 16384
/** What a masked frame of a small message adds to it. */
const FRAME_HEAD = 6
/** Files go out in pieces of this size, and each one that the system takes is progress. */
const FILE_CHUNK = 16384
const U32_MAX = 0xffffffff

export const CLOSE_GOING_AWAY = 1001
const CLOSE_IDLE = 1001
const CLOSE_NORMAL = 1000
const CLOSE_TEXT = 1003
const CLOSE_NO_HELLO = 1008
const CLOSE_TOO_BIG = 1009
export const CLOSE_INTERNAL = 1011

export type NetEvent =
  | { kind: 'Opened', conn: number }
  | { kind: 'Message', conn: number, payload: Uint8Array }
  | { kind: 'Closed', conn: number }

/**
 * Answers a client's close frame with 1000, as the protocol says, where `ws` would repeat the client's code. For that
 * answer, and nothing else, `ws` calls `close` with no code or with the client's reason.
 */
class PeerSocket extends WebSocket {
  override close(code?: number, reason?: string | Buffer): void {
    super.close(code === undefined || reason !== undefined ? CLOSE_NORMAL : code)
  }
}

interface Conn {
  socket: Socket
  /** Its one request has been taken care of. */
  answered: boolean
  /** When the socket is destroyed, or for an open WebSocket closed, unless it gets on with it. */
  deadline_ns: bigint
  ws: WebSocket | null
  /** Non-zero once upgraded to a WebSocket. */
  id: number
  /** The client's address, once upgraded. */
  addr: string
  /** `Opened` has been reported and `Closed` has not. */
  open: boolean
  /** The game has let this connection in (a valid Hello). */
  joined: boolean
  /** Bytes of frames read this turn. */
  read: number
}

export interface NetOptions {
  root: string
  admission?: Admission | undefined
  /** Answers `/ice`. */
  ice?: IceSource | undefined
  /** Answers `/status`. */
  status: () => GameStatus
  log: Log
  now: () => bigint
  /** Called when there is an event to take. */
  wake: () => void
}

export class Net {
  private readonly opts: NetOptions
  private readonly admission: Admission
  private readonly http: Server
  private readonly wss: WebSocketServer
  private readonly conns = new Map<Duplex, Conn>()
  /** The connections the game knows, by id. */
  private readonly live = new Map<number, Conn>()
  private events: NetEvent[] = []
  private next_id = 1
  private readonly accept_log = new LogGate()

  constructor(opts: NetOptions) {
    this.opts = opts
    this.admission = opts.admission ?? DEFAULT_ADMISSION
    this.wss = new WebSocketServer({
      noServer: true, clientTracking: false, perMessageDeflate: false, maxPayload: MAX_SIGNAL_MESSAGE, autoPong: false,
      // Text is refused whatever is in it.
      skipUTF8Validation: true, handleProtocols: () => false, WebSocket: PeerSocket,
    })
    this.wss.on('wsClientError', (_err, socket) => this.refuse(socket))
    this.http = createServer({
      maxHeaderSize: MAX_REQUEST_HEAD,
      // These two would answer in their own way; `request_ok` and the deadlines see to it.
      requireHostHeader: false, headersTimeout: 0, requestTimeout: 0,
    })
    // Further ones are closed at once.
    this.http.maxConnections = MAX_CONNS
    // Not in the documentation: without it a client that closes its sending side has its response cut short.
    Object.assign(this.http, { httpAllowHalfOpen: true })
    this.http.on('connection', (socket: Socket) => this.admit(socket))
    const on_request = (req: IncomingMessage): void => this.on_request(req)
    this.http.on('request', on_request)
    this.http.on('checkContinue', on_request)
    this.http.on('checkExpectation', (req: IncomingMessage) => this.refuse(req.socket))
    this.http.on('connect', (req: IncomingMessage) => this.refuse(req.socket))
    this.http.on('upgrade', (req: IncomingMessage, _socket: Duplex, head: Buffer) => this.on_upgrade(req, head))
    this.http.on('clientError', (err: NodeJS.ErrnoException, socket: Duplex) => {
      // The parser's errors are bad requests, unless the peer has just stopped half-way. Others are the socket's.
      const answered = this.conns.get(socket)?.answered ?? false
      if (err.code?.startsWith('HPE_') && (answered || err.code !== 'HPE_INVALID_EOF_STATE')) this.refuse(socket)
      else socket.destroy()
    })
  }

  listen(port: number, host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      this.http.once('error', reject)
      this.http.listen(port, host, () => {
        this.http.off('error', reject)
        this.http.on('error', (err) => {
          if (this.accept_log.due(this.opts.now())) this.opts.log(`mall-server: accept failed: ${err.message}`)
        })
        resolve((this.http.address() as AddressInfo).port)
      })
    })
  }

  /** Stops accepting, says goodbye to everyone and resolves when all are gone, which is after `NET_LINGER_NS` at most. */
  async shutdown(): Promise<void> {
    const closed = new Promise<void>((resolve) => this.http.close(() => resolve()))
    this.close_all(CLOSE_GOING_AWAY)
    for (const c of this.conns.values()) if (c.ws === null) c.socket.destroy()
    const timer = setTimeout(() => {
      for (const c of this.conns.values()) c.socket.destroy()
    }, Number(NET_LINGER_NS / 1_000_000n))
    await closed
    clearTimeout(timer)
  }

  /** What has happened since the last call. Lets those read on who had sent enough for one turn. */
  take_events(): NetEvent[] {
    for (const c of this.live.values()) {
      c.read = 0
      if (c.ws?.isPaused) c.ws.resume()
    }
    const events = this.events
    this.events = []
    return events
  }

  /** Sends one binary message. Unknown or closing connections are ignored. */
  send(conn: number, payload: Uint8Array): void {
    const c = this.live.get(conn)
    if (!c?.ws || c.ws.readyState !== c.ws.OPEN) return
    c.ws.send(payload)
    this.enforce_cap(c)
  }

  /** Sends a close frame and stops listening to the connection. Unknown or already closing ones are ignored. */
  close(conn: number, code: number): void {
    const c = this.live.get(conn)
    if (!c?.ws) return
    c.ws.close(code)
    this.finish(c)
  }

  close_all(code: number): void {
    for (const conn of [...this.live.keys()]) this.close(conn, code)
  }

  /** Connections that the game has not let in yet. */
  waiting(): number[] {
    return [...this.live.values()].filter((c) => !c.joined).map((c) => c.id)
  }

  /** The game has let `conn` in: from now on it only has to keep talking. */
  joined(conn: number): void {
    const c = this.live.get(conn)
    if (!c) return
    c.joined = true
    c.deadline_ns = this.opts.now() + NET_IDLE_NS
  }

  /** Drops every connection that has run out of time. The loop calls this once a turn. */
  expire(): void {
    const now = this.opts.now()
    for (const c of this.conns.values()) {
      // Closed by the peer, or by `ws` over a frame that breaks the rules.
      if (c.open && c.ws?.readyState !== c.ws?.OPEN) this.finish(c)
      if (now < c.deadline_ns) continue
      if (c.open) this.close(c.id, c.joined ? CLOSE_IDLE : CLOSE_NO_HELLO)
      else c.socket.destroy()
    }
  }

  private push(event: NetEvent): void {
    this.events.push(event)
    this.opts.wake()
  }

  private admit(socket: Socket): void {
    const c: Conn = {
      socket, answered: false, deadline_ns: this.opts.now() + NET_HANDSHAKE_NS, ws: null, id: 0, addr: '', open: false,
      joined: false, read: 0,
    }
    this.conns.set(socket, c)
    // `http` and `ws` each handle errors while the socket is theirs. Between and after them it is ours.
    socket.on('error', () => {})
    socket.on('close', () => {
      this.conns.delete(socket)
      this.report_closed(c)
    })
  }

  private report_closed(c: Conn): void {
    if (!c.open) return
    c.open = false
    this.live.delete(c.id)
    this.push({ kind: 'Closed', conn: c.id })
  }

  /** The game is done with a connection whose close frame is on its way. */
  private finish(c: Conn): void {
    this.report_closed(c)
    c.deadline_ns = this.opts.now() + NET_LINGER_NS
    // What it still sends is read and dropped, even if it had been told to wait.
    if (c.ws?.isPaused) c.ws.resume()
    c.socket.end()
  }

  /** Drops a peer that has stopped reading, discarding what it never took. */
  private enforce_cap(c: Conn): void {
    if (c.ws === null || c.ws.bufferedAmount <= MAX_OUTBOX) return
    c.ws.terminate()
    this.report_closed(c)
  }

  // ---- HTTP ----

  private on_request(req: IncomingMessage): void {
    const c = this.conns.get(req.socket)
    // One request each: what follows it on the same connection is not looked at.
    if (!c || c.answered) return
    // A body is read and dropped.
    req.resume()
    const path = request_path(req)
    if (path === null || path === '/ws') {
      this.refuse(c.socket)
      return
    }
    c.answered = true
    const served = path === '/ice' ? this.serve_ice(c) : path === '/status' ? this.serve_status(c) : this.serve_file(c, path)
    served.catch(() => c.socket.destroy())
  }

  private on_upgrade(req: IncomingMessage, head: Buffer): void {
    const c = this.conns.get(req.socket)
    if (!c || c.answered) return
    if (request_path(req) !== '/ws') {
      // Nobody reads the socket now, and unread it would not tell of its end.
      c.socket.resume()
      this.on_request(req)
      return
    }
    if (!origin_ok(req, this.admission.origins)) {
      this.refuse(c.socket, '403 Forbidden')
      return
    }
    const addr = client_addr(req, this.admission.trust_proxy)
    let same = 0
    for (const other of this.live.values()) if (other.addr === addr) same++
    if (same >= this.admission.max_per_addr) {
      this.refuse(c.socket, '429 Too Many Requests')
      return
    }
    c.addr = addr
    this.wss.handleUpgrade(req, c.socket, head, (ws) => this.upgraded(c, ws))
  }

  private refuse(socket: Duplex, status = '400 Bad Request'): void {
    const c = this.conns.get(socket)
    if (!c || !socket.writable) {
      socket.destroy()
      return
    }
    // Whatever follows the one request is not looked at.
    if (c.answered) return
    c.answered = true
    socket.resume()
    const body = `${status.slice(4).toLowerCase()}\n`
    socket.write(response_head(status, 'text/plain', body.length) + body)
    this.end_response(c)
  }

  private async serve_file(c: Conn, path: string): Promise<void> {
    const file = await open_static(this.opts.root, path)
    if (file === null) {
      c.socket.write(response_head('404 Not Found', 'text/plain', 10) + 'not found\n')
      this.end_response(c)
      return
    }
    try {
      await write(c.socket, response_head('200 OK', file.type, file.size))
      let left = file.size
      while (left > 0) {
        const { bytesRead, buffer } = await file.handle.read(Buffer.allocUnsafe(Math.min(FILE_CHUNK, left)))
        if (bytesRead === 0) throw new Error('the file has become shorter')
        await write(c.socket, buffer.subarray(0, bytesRead))
        left -= bytesRead
        // A response that is getting through, however slowly, is not cut off.
        c.deadline_ns = this.opts.now() + NET_HANDSHAKE_NS
      }
    } finally {
      await file.handle.close()
    }
    this.end_response(c)
  }

  /** The STUN and TURN servers for voice, as `RTCPeerConnection` takes them. Nobody may keep it: the logins run out. */
  private async serve_ice(c: Conn): Promise<void> {
    await this.serve_json(c, { iceServers: await (this.opts.ice ?? STUN_ONLY)() })
  }

  /** How the game stands, for whoever has not joined. Async, so that a world that throws costs this request only. */
  private async serve_status(c: Conn): Promise<void> {
    await this.serve_json(c, this.opts.status())
  }

  /** What is only true now, so nobody may keep it. */
  private async serve_json(c: Conn, what: unknown): Promise<void> {
    const body = JSON.stringify(what)
    const head = response_head('200 OK', 'application/json', Buffer.byteLength(body), 'Cache-Control: no-store\r\n')
    await write(c.socket, head + body)
    this.end_response(c)
  }

  private end_response(c: Conn): void {
    c.socket.end(() => {
      c.deadline_ns = this.opts.now() + NET_LINGER_NS
    })
  }

  // ---- WebSocket ----

  private upgraded(c: Conn, ws: WebSocket): void {
    c.answered = true
    c.ws = ws
    c.id = this.next_id
    // Id 0 means "not a WebSocket", so the counter skips it when it wraps.
    this.next_id = c.id === U32_MAX ? 1 : c.id + 1
    c.open = true
    c.deadline_ns = this.opts.now() + NET_HANDSHAKE_NS
    this.live.set(c.id, c)
    this.push({ kind: 'Opened', conn: c.id })
    ws.on('message', (data: Buffer, binary: boolean) => {
      if (!c.open) return
      this.heard(c, data.length)
      if (binary && data.length > MAX_MESSAGE && data[0] !== C_SIGNAL) this.close(c.id, CLOSE_TOO_BIG)
      else if (binary) this.push({ kind: 'Message', conn: c.id, payload: data })
      else this.close(c.id, CLOSE_TEXT)
    })
    ws.on('ping', (data: Buffer) => {
      if (!c.open || ws.readyState !== ws.OPEN) return
      this.heard(c, data.length)
      ws.pong(data)
      this.enforce_cap(c)
    })
    ws.on('pong', (data: Buffer) => this.heard(c, data.length))
    // `ws` has sent the close frame for it.
    ws.on('error', () => {
      if (c.open) this.finish(c)
    })
  }

  private heard(c: Conn, bytes: number): void {
    if (c.joined && c.open) c.deadline_ns = this.opts.now() + NET_IDLE_NS
    c.read += bytes + FRAME_HEAD
    if (c.read < READ_CHUNK || !c.open || c.ws?.isPaused) return
    c.ws?.pause()
    this.opts.wake()
  }
}

function response_head(status: string, type: string, length: number, more = ''): string {
  return `HTTP/1.1 ${status}\r\nContent-Type: ${type}\r\nContent-Length: ${length}\r\n${more}Connection: close\r\n\r\n`
}

/** Resolves when the system has taken `data`, and rejects if the socket is gone. */
function write(socket: Socket, data: string | Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(data, (err) => (err ? reject(err) : resolve()))
  })
}

/** The path asked for, without its query; null for a bad request that Node's parser takes. */
function request_path(req: IncomingMessage): string | null {
  const url = req.url ?? ''
  const version = req.httpVersion
  const hosts = req.headersDistinct.host?.length ?? 0
  if (req.method !== 'GET' || (version !== '1.1' && version !== '1.0')) return null
  if (hosts > 1 || (hosts === 0 && version === '1.1')) return null
  if (/[^\x21-\x7e]|[#\\]/.test(url) || !/^(\/|https?:\/\/)/.test(url)) return null
  return url.split('?', 1)[0] ?? null
}

/**
 * Whether the page that opens a game connection may: browsers name its origin and let any page try. Other programs
 * (the bots) name none, or whatever they like, so this protects players' browsers and not the server.
 */
function origin_ok(req: IncomingMessage, allowed: ReadonlySet<string> | null): boolean {
  const { origin, host } = req.headers
  if (origin === undefined) return true
  if (allowed !== null) return allowed.has(origin.toLowerCase())
  return host !== undefined && URL.parse(origin)?.host === host.toLowerCase()
}

/** Where a connection comes from. A proxy's headers are only looked at if it is trusted: anybody can send them. */
function client_addr(req: IncomingMessage, trust_proxy: boolean): string {
  const from = (name: string): string | undefined => req.headersDistinct[name]?.[0]?.split(',', 1)[0]?.trim() || undefined
  const named = trust_proxy ? from('fly-client-ip') ?? from('x-forwarded-for') : undefined
  return named ?? req.socket.remoteAddress ?? ''
}
