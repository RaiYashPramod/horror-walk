// The transport as a peer sees it, over real sockets.
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { DEFAULT_ADMISSION } from '../src/config.ts'
import { content_type, static_file } from '../src/static.ts'
import { MAX_CONNS } from '../src/transport.ts'
import {
  BINARY, CLOSE, CONTINUATION, HANDSHAKE, NoteGame, PING, RawClient, TEXT, frame, get, public_dir, serve, sleep,
  test_clock, until, upgraded,
} from './net_helpers.ts'

const noted = async (): Promise<{ game: NoteGame, port: number }> => {
  const game = new NoteGame()
  return { game, port: await serve({ make_world: () => game }) }
}

/** Long enough for several turns of the loop. */
const turns = (): Promise<void> => sleep(120)

describe('WebSocket', () => {
  test('masked client binary frame is delivered unmasked', async () => {
    const { game, port } = await noted()
    const c = new RawClient(port).send(Buffer.concat([Buffer.from(HANDSHAKE), frame(true, BINARY, [1, 2, 3])]))
    await until(() => game.notes.length === 2 && c.text().includes('\r\n\r\n'))
    expect(game.text()).toBe('O1 M1:3')
    expect([...game.payloads[0]!]).toEqual([1, 2, 3])
    expect(c.text()).toMatch(/^HTTP\/1\.1 101/)
    expect(c.text()).toContain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
  })

  test('unmasked client frame closes the connection', async () => {
    const { game, port } = await noted()
    const c = await upgraded(port)
    c.send(frame(true, BINARY, [1], false), frame(true, BINARY, [1]))
    expect(await c.close_code()).toBe(1002)
    await turns()
    expect(game.text()).toBe('O1 C1')
  })

  test('fragmented message is reassembled', async () => {
    const { game, port } = await noted()
    const c = await upgraded(port)
    c.send(frame(false, BINARY, [1, 2]), frame(false, CONTINUATION, [3]), frame(true, CONTINUATION, [4, 5]))
    await until(() => game.payloads.length === 1)
    expect([...game.payloads[0]!]).toEqual([1, 2, 3, 4, 5])
  })

  test('message over 256 bytes closes with 1009', async () => {
    const { game, port } = await noted()
    const whole = await upgraded(port)
    whole.send(frame(true, BINARY, new Uint8Array(256)))
    await until(() => game.text() === 'O1 M1:256')
    whole.send(frame(true, BINARY, new Uint8Array(257)))
    expect(await whole.close_code()).toBe(1009)
    const parts = await upgraded(port)
    parts.send(frame(false, BINARY, new Uint8Array(200)), frame(true, CONTINUATION, new Uint8Array(57)))
    expect(await parts.close_code()).toBe(1009)
    await until(() => game.text() === 'O1 M1:256 C1 O2 C2')
  })

  test('a text frame closes with 1003, whatever is in it', async () => {
    const { game, port } = await noted()
    for (const payload of [[0x68, 0x69], [0xff, 0xfe]]) {
      const c = await upgraded(port)
      c.send(frame(true, TEXT, payload), frame(true, BINARY, [1]))
      expect(await c.close_code()).toBe(1003)
    }
    await turns()
    expect(game.text()).toBe('O1 C1 O2 C2')
  })

  test('ping is answered with pong carrying the same payload', async () => {
    const { game, port } = await noted()
    const c = await upgraded(port)
    c.send(frame(true, PING, [0x68, 0x69]))
    await until(() => c.got.length >= 4)
    expect([...c.got]).toEqual([0x8a, 2, 0x68, 0x69])
    // More at once than `ws` would put up with by itself.
    c.got = Buffer.alloc(0)
    c.send(Buffer.concat(Array.from({ length: 500 }, () => frame(true, PING, []))))
    await until(() => c.got.length === 1000)
    expect(game.text()).toBe('O1')
  })

  test('close frame is echoed with code 1000', async () => {
    const { game, port } = await noted()
    for (const payload of [[0x03, 0xe9], [0x0f, 0xa0, 0x68, 0x69], []]) {
      const c = await upgraded(port)
      c.send(frame(true, CLOSE, payload))
      expect(await c.close_code()).toBe(1000)
    }
    await until(() => game.notes.length === 6)
    expect(game.notes.toSorted().join(' ')).toBe('C1 C2 C3 O1 O2 O3')
  })

  test('send queues one binary frame and ignores unknown connections', async () => {
    const { Bytes } = await import('../src/bytes.ts')
    const game = new NoteGame()
    game.on_message = (conn, payload, _now, out) => {
      const bytes = new Bytes()
      bytes.push_bytes(payload)
      out.push({ conn: 99, bytes, close: 1000 }, { conn: 0, bytes, close: null }, { conn, bytes, close: null })
    }
    const c = await upgraded(await serve({ make_world: () => game }))
    c.send(frame(true, BINARY, [7, 8]))
    await until(() => c.got.length > 0)
    await turns()
    expect([...c.got]).toEqual([0x82, 2, 7, 8])
  })

  test('close queues a close frame with the code and reports Closed once', async () => {
    const { Bytes } = await import('../src/bytes.ts')
    const game = new NoteGame()
    game.on_message = (conn, _payload, _now, out) => {
      const bytes = new Bytes()
      bytes.push_byte(9)
      for (const close of [4001, 1000]) out.push({ conn, bytes, close })
    }
    const c = await upgraded(await serve({ make_world: () => game }))
    c.send(frame(true, BINARY, [1]))
    expect(await c.close_code()).toBe(4001)
    expect([...c.got]).toEqual([0x82, 1, 9, 0x88, 2, 0x0f, 0xa1])
    await turns()
    expect(game.text()).toBe('O1 C1')
  })

  test('a peer that vanishes is reported Closed', async () => {
    const { game, port } = await noted()
    const c = await upgraded(port)
    c.socket.resetAndDestroy()
    await until(() => game.text() === 'O1 C1')
  })

  test('neither compression nor a subprotocol is agreed to', async () => {
    const { port } = await noted()
    const extra = 'Sec-WebSocket-Extensions: permessage-deflate\r\nSec-WebSocket-Protocol: chat\r\n\r\n'
    const c = new RawClient(port).send(HANDSHAKE.replace(/\r\n$/, extra))
    await until(() => c.text().includes('\r\n\r\n'))
    expect(c.text()).toMatch(/^HTTP\/1\.1 101/)
    expect(c.text()).not.toMatch(/deflate|chat/)
  })
})

describe('limits and deadlines', () => {
  test('connection with more than 1 MiB queued is closed', async () => {
    const { Bytes } = await import('../src/bytes.ts')
    const game = new NoteGame()
    const chunk = new Bytes()
    chunk.push_bytes(new Uint8Array(65536))
    game.step = (out) => {
      for (const conn of game.players) for (let i = 0; i < 4; i++) out.push({ conn, bytes: chunk, close: null })
    }
    const port = await serve({ make_world: () => game })
    const [slow, fast] = [await upgraded(port), await upgraded(port)]
    slow.socket.pause()
    game.players.add(1).add(2)
    await until(() => game.notes.includes('C1'), 10_000)
    // One that reads goes on.
    const before = fast.got.length
    await until(() => fast.got.length > before)
    expect(game.text()).toBe('O1 O2 C1')
    game.players.clear()
  })

  test('65th connection is refused', async () => {
    const game = new NoteGame()
    const port = await serve({ make_world: () => game, admission: { ...DEFAULT_ADMISSION, max_per_addr: 1000 } })
    const all: RawClient[] = []
    for (let i = 0; i < MAX_CONNS; i++) all.push(await upgraded(port))
    const extra = new RawClient(port).send(HANDSHAKE)
    await until(() => extra.ended)
    expect(extra.text()).toBe('')
    expect(all.some((c) => c.ended)).toBe(false)
    // A place that is given up is there for the next.
    all[0]!.socket.destroy()
    await until(() => game.notes.includes('C1'))
    await upgraded(port)
  })

  test('a connection that never finishes its request is closed after 10 s', async () => {
    const clock = test_clock()
    const c = new RawClient(await serve({ now: clock.now })).send('GET / HT')
    await turns()
    clock.advance(9999)
    await turns()
    expect(c.ended).toBe(false)
    clock.advance(1)
    expect(await c.end()).toBe('')
  })

  test('an upgraded connection without a Hello is closed after 10 s, and the game is told', async () => {
    const clock = test_clock()
    const game = new NoteGame()
    const c = new RawClient(await serve({ now: clock.now, make_world: () => game }))
    await turns()
    // Upgraded late in its first 10 s: the Hello gets 10 s of its own.
    clock.advance(9000)
    c.send(HANDSHAKE)
    await until(() => game.text() === 'O1')
    clock.advance(9000)
    // Chatter that is not a Hello buys no time.
    c.send(frame(true, PING, [1]))
    await turns()
    clock.advance(999)
    await turns()
    expect(game.text()).toBe('O1')
    clock.advance(1)
    expect(await c.close_code()).toBe(1008)
    await until(() => game.text() === 'O1 C1')
  })

  test('a joined connection is closed after 30 s of silence, and any frame starts them again', async () => {
    const clock = test_clock()
    const game = new NoteGame()
    game.players.add(1)
    const c = await upgraded(await serve({ now: clock.now, make_world: () => game }))
    await turns()
    clock.advance(29999)
    c.send(frame(true, BINARY, [3]))
    await until(() => game.text() === 'O1 M1:1')
    clock.advance(29999)
    await turns()
    expect(c.ended).toBe(false)
    clock.advance(1)
    expect(await c.close_code()).toBe(1001)
    await until(() => game.notes.at(-1) === 'C1')
  })

  test('a response nobody takes is dropped at the deadline', async () => {
    const clock = test_clock()
    const root = public_dir({ 'big.bin': Buffer.alloc(20_000_000) })
    const c = new RawClient(await serve({ now: clock.now, root }))
    c.socket.pause()
    c.send('GET /big.bin HTTP/1.1\r\nHost: x\r\n\r\n')
    await sleep(500)
    clock.advance(10_000)
    await turns()
    c.socket.resume()
    await until(() => c.ended)
    expect(c.got.length).toBeLessThan(20_000_000)
  })

  test('a peer that keeps its side open after the close loses the socket a second later', async () => {
    const clock = test_clock()
    const c = await upgraded(await serve({ now: clock.now }))
    c.send(frame(true, TEXT, []))
    expect(await c.close_code()).toBe(1003)
    let reset = false
    c.socket.on('error', () => { reset = true })
    clock.advance(1000)
    await turns()
    for (let i = 0; i < 20 && !reset; i++) {
      c.send('x')
      await sleep(10)
    }
    expect(reset).toBe(true)
  })

  test('a half-closed peer keeps an unfinished HTTP response, and nothing else', async () => {
    const body = randomBytes(3_000_000)
    const port = await serve({ root: public_dir({ 'big.bin': body }) })
    const c = new RawClient(port)
    c.socket.end('GET /big.bin HTTP/1.1\r\nHost: x\r\n\r\n')
    await c.end()
    const got = c.got.subarray(c.got.indexOf('\r\n\r\n') + 4)
    expect(createHash('sha1').update(got).digest('hex')).toBe(createHash('sha1').update(body).digest('hex'))
    const half = new RawClient(port)
    half.socket.end('GET / HT')
    expect(await half.end()).toBe('')
  })

  test('accept errors are logged once a second at most', async () => {
    const clock = test_clock()
    const lines: string[] = []
    const { GameServer } = await import('../src/server.ts')
    const server = new GameServer({ root: '/nonexistent', now: clock.now, log: (line) => lines.push(line) })
    await server.listen(0, '127.0.0.1')
    const http = server.net['http']
    for (let i = 0; i < 10; i++) {
      clock.advance(100)
      http.emit('error', new Error('accept EMFILE'))
    }
    expect(lines).toEqual(['mall-server: accept failed: accept EMFILE'])
    clock.advance(100)
    http.emit('error', new Error('accept EMFILE'))
    expect(lines.length).toBe(2)
    await server.stop()
  })
})

describe('static files', () => {
  test('GET / serves public/index.html under MemFs', async () => {
    const port = await serve({ root: public_dir({ 'index.html': '<h1>hi</h1>' }) })
    expect(await get(port, 'GET / HTTP/1.1\r\nHost: x\r\n\r\n')).toBe(
      'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 11\r\nConnection: close\r\n\r\n<h1>hi</h1>',
    )
  })

  test('GET /../secret is 404', async () => {
    const dir = public_dir({ secret: 's3cret' })
    const root = join(dir, 'public')
    mkdirSync(root)
    writeFileSync(join(root, 'index.html'), 'hi')
    const port = await serve({ root })
    for (const target of ['/../secret', `/${dir}/secret`, '/a/../../secret', '/%2e%2e/secret', '/..%2fsecret']) {
      const reply = await get(port, `GET ${target} HTTP/1.1\r\nHost: x\r\n\r\n`)
      expect(reply).toMatch(/^HTTP\/1\.1 404/)
      expect(reply).not.toContain('s3cret')
    }
  })

  test('GET /nope is 404, and so is a directory', async () => {
    const root = public_dir({})
    mkdirSync(join(root, 'assets'))
    const port = await serve({ root })
    for (const target of ['/nope', '/assets', '/assets/', '/', '/ws/']) {
      expect(await get(port, `GET ${target} HTTP/1.1\r\nHost: x\r\n\r\n`)).toMatch(/^HTTP\/1\.1 404/)
    }
  })

  test('non-GET or bad head is 400 and closes', async () => {
    const port = await serve({ root: public_dir({ 'index.html': 'hi' }) })
    const bad = [
      'POST / HTTP/1.1\r\nHost: x\r\n\r\n', 'HEAD / HTTP/1.1\r\nHost: x\r\n\r\n', 'BREW / HTTP/1.1\r\nHost: x\r\n\r\n',
      'CONNECT x:80 HTTP/1.1\r\nHost: x\r\n\r\n', 'nonsense\r\n\r\n', 'GET /\r\n\r\n', 'GET / HTTP/1.1\r\n\r\n',
      'GET /ws HTTP/1.1\r\nHost: x\r\n\r\n', HANDSHAKE.replace('GET', 'POST'), HANDSHAKE.replace(/Sec-WebSocket-Key.*\r\n/, ''),
      'a'.repeat(9000), 'GET / HTTP/1.1\r\nHost: x\r\nExpect: tea\r\n\r\n',
    ]
    for (const request of bad) {
      expect(await get(port, request), request.slice(0, 40)).toBe(
        'HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\nContent-Length: 12\r\nConnection: close\r\n\r\nbad request\n',
      )
    }
  })

  test('a request head over 8192 bytes is refused even when it arrives whole', async () => {
    const port = await serve({ root: public_dir({ 'index.html': 'hi' }) })
    const padded = (n: number): string => `GET / HTTP/1.1\r\nHost: x\r\nX-Pad: ${'a'.repeat(n)}\r\n\r\n`
    expect(await get(port, padded(8192))).toMatch(/^HTTP\/1\.1 400/)
    expect(await get(port, padded(8000))).toMatch(/^HTTP\/1\.1 200/)
  })

  test('an upgrade elsewhere than at /ws is served as if it had not asked', async () => {
    const port = await serve({ root: public_dir({ 'index.html': 'hi' }) })
    expect(await get(port, HANDSHAKE.replace('/ws', '/'))).toMatch(/^HTTP\/1\.1 200 OK[^]*\r\n\r\nhi$/)
  })

  test('only the first request on a connection is answered, whole', async () => {
    const port = await serve({ root: public_dir({ 'index.html': 'hi', 'big.bin': Buffer.alloc(1_000_000, 7) }) })
    for (const more of ['GET / HTTP/1.1\r\nHost: x\r\n\r\n', '\0\0 garbage \r\n\r\n']) {
      const reply = await get(port, `GET /big.bin HTTP/1.1\r\nHost: x\r\n\r\n${more}`)
      expect(reply.match(/HTTP\/1\.1/g)?.length).toBe(1)
      expect(reply.length - reply.indexOf('\r\n\r\n') - 4).toBe(1_000_000)
    }
  })

  test('paths and types', () => {
    expect(static_file('/srv', '/')).toBe('/srv/index.html')
    expect(static_file('/srv', '/a/b.js')).toBe('/srv/a/b.js')
    for (const path of ['', 'a', '//a', '/..', '/a..b']) expect(static_file('/srv', path)).toBeNull()
    expect(content_type('a/b.js')).toBe('text/javascript')
    expect(content_type('a.wasm')).toBe('application/wasm')
    expect(content_type('a.js/b')).toBe('application/octet-stream')
    expect(content_type('kit.glb')).toBe('application/octet-stream')
  })
})
