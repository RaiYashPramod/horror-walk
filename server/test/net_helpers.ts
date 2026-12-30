// A server on a port of its own, and clients that send it exactly the bytes a test wants.
import { once } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { GameServer, type Game, type ServerOptions } from '../src/server.ts'
import type { GameStatus } from '../src/status.ts'
import type { Outbound } from '../src/world.ts'

const running: GameServer[] = []
const sockets: Socket[] = []

afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy()
  await Promise.all(running.splice(0).map((s) => s.stop()))
})

export async function serve(opts: Partial<ServerOptions> = {}): Promise<number> {
  const server = new GameServer({ root: '/nonexistent', log: () => {}, ...opts })
  running.push(server)
  return server.listen(0, '127.0.0.1')
}

/** A time that stands still until told otherwise. The loop still wakes up, so what is due by it happens. */
export function test_clock(): { now: () => bigint, advance: (ms: number) => void } {
  let t = 1_000_000_000_000n
  return { now: () => t, advance: (ms) => { t += BigInt(ms) * 1_000_000n } }
}

/** A game that does nothing but note what it is told. */
export class NoteGame implements Game {
  notes: string[] = []
  players = new Set<number>()
  payloads: Uint8Array[] = []
  on_open(conn: number): void { this.notes.push(`O${conn}`) }
  on_message(conn: number, payload: Uint8Array, _now: bigint, _out: Outbound[]): void {
    this.notes.push(`M${conn}:${payload.length}`)
    this.payloads.push(payload)
  }
  on_close(conn: number): void { this.notes.push(`C${conn}`) }
  is_joined(conn: number): boolean { return this.players.has(conn) }
  step(_out: Outbound[]): void {}
  status(): GameStatus { return { phase: 'lobby', players: this.players.size, seats: 4, free: 4 - this.players.size, joinable: true } }
  text(): string { return this.notes.join(' ') }
}

export function public_dir(files: Record<string, string | Buffer>): string {
  const dir = mkdtempSync(join(tmpdir(), 'mall-test-'))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return dir
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export async function until(what: () => boolean, ms = 5000): Promise<void> {
  const end = performance.now() + ms
  while (!what()) {
    if (performance.now() > end) throw new Error(`not within ${ms} ms: ${what}`)
    await sleep(2)
  }
}

export const HANDSHAKE = 'GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
  + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'

export const CONTINUATION = 0
export const TEXT = 1
export const BINARY = 2
export const CLOSE = 8
export const PING = 9

/** A frame as a client sends it. */
export function frame(fin: boolean, opcode: number, payload: readonly number[] | Uint8Array, masked = true): Buffer {
  const n = payload.length
  const mask = masked ? [1, 2, 3, 4] : []
  const length = n < 126 ? [n] : [126, n >> 8, n & 0xff]
  length[0]! |= masked ? 0x80 : 0
  const body = Array.from(payload, (b, i) => b ^ (mask[i % 4] ?? 0))
  return Buffer.from([(fin ? 0x80 : 0) | opcode, ...length, ...mask, ...body])
}

export class RawClient {
  readonly socket: Socket
  got = Buffer.alloc(0)
  /** The server has closed its side, or reset the connection. */
  ended = false

  constructor(port: number) {
    this.socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true })
    sockets.push(this.socket)
    this.socket.on('data', (d) => { this.got = Buffer.concat([this.got, d]) })
    this.socket.on('end', () => { this.ended = true })
    this.socket.on('close', () => { this.ended = true })
    this.socket.on('error', () => {})
  }

  send(...parts: (string | Uint8Array)[]): this {
    for (const p of parts) this.socket.write(p)
    return this
  }

  text(): string {
    return this.got.toString('latin1')
  }

  async end(): Promise<string> {
    await until(() => this.ended)
    return this.text()
  }

  /** Waits for the server to end the connection; the code in the close frame, which must be the last thing it sent. */
  async close_code(): Promise<number | null> {
    await until(() => this.ended)
    const tail = this.got.subarray(-4)
    return tail[0] === 0x88 && tail[1] === 2 ? tail.readUInt16BE(2) : null
  }
}

/** A connection that has been upgraded; `got` starts after the handshake. */
export async function upgraded(port: number): Promise<RawClient> {
  const c = new RawClient(port)
  await once(c.socket, 'connect')
  c.send(HANDSHAKE)
  await until(() => c.text().includes('\r\n\r\n'))
  c.got = c.got.subarray(c.got.indexOf('\r\n\r\n') + 4)
  return c
}

export async function get(port: number, request: string): Promise<string> {
  return new RawClient(port).send(request).end()
}
