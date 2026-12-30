// The loop: what it does when the game throws, how it keeps time, and how it ends.
import { describe, expect, test } from 'vitest'
import { GameServer } from '../src/server.ts'
import { SESSION_VERSION } from '../src/session.ts'
import { World } from '../src/world.ts'
import { BINARY, NoteGame, RawClient, frame, serve, sleep, until, upgraded } from './net_helpers.ts'

const hello = (token: number): Buffer => frame(true, BINARY, [1, SESSION_VERSION, ...Array<number>(16).fill(token), 1, 0x61])

describe('loop', () => {
  test('an exception over one connection closes that one only, and is logged at most once a second', async () => {
    const game = new NoteGame()
    game.on_message = (conn, payload) => {
      if (payload[0] === 66) throw new Error('boom')
      game.notes.push(`M${conn}`)
    }
    const lines: string[] = []
    const port = await serve({ make_world: () => game, log: (line) => lines.push(line) })
    const [good, ...bad] = [await upgraded(port), await upgraded(port), await upgraded(port)]
    for (const c of bad) c.send(frame(true, BINARY, [66]))
    for (const c of bad) expect(await c.close_code()).toBe(1011)
    good!.send(frame(true, BINARY, [1]))
    await until(() => game.notes.includes('M1'))
    expect(game.notes).toContain('C2')
    expect(game.notes).toContain('C3')
    expect(good!.ended).toBe(false)
    expect(lines.length).toBe(1)
    expect(lines[0]).toMatch(/closing connection [23], Message failed: Error: boom\n +at /)
  })

  test('an exception from on_open or on_close is contained too', async () => {
    const game = new NoteGame()
    game.on_open = (conn) => { if (conn === 1) throw new Error('open') }
    game.on_close = (conn) => { throw new Error(`close ${conn}`) }
    const port = await serve({ make_world: () => game })
    const c = new RawClient(port).send('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n')
    expect(await c.close_code()).toBe(1011)
    const d = await upgraded(port)
    d.send(frame(true, BINARY, [1]))
    await until(() => game.notes.includes('M2:1'))
  })

  test('an exception in a tick disconnects everyone and starts a new world', async () => {
    const worlds: World[] = []
    const lines: string[] = []
    const port = await serve({
      log: (line) => lines.push(line),
      make_world: (now_ns) => {
        const w = World.new(BigInt(worlds.length + 1), now_ns)
        worlds.push(w)
        return w
      },
    })
    const [a, b] = [await upgraded(port), await upgraded(port)]
    a.send(hello(1))
    b.send(hello(2))
    await until(() => worlds[0]!.players.length === 2)
    worlds[0]!.step = () => { throw new Error('half a tick') }
    expect(await a.close_code()).toBe(1011)
    expect(await b.close_code()).toBe(1011)
    expect(worlds.length).toBe(2)
    expect(lines).toEqual([expect.stringMatching(/a tick failed, starting over: Error: half a tick\n +at /)])
    // The same player is back at once, in the new one, and it ticks.
    const again = await upgraded(port)
    again.send(hello(1))
    await until(() => worlds[1]!.players.length === 1)
    const tick = worlds[1]!.tick
    await until(() => worlds[1]!.tick > tick + 2)
    expect(worlds[1]!.players[0]!.id).toBe(0)
    expect(again.ended).toBe(false)
  })

  test('it ticks at 30 Hz, and catches up at most 5 ticks after a stall', async () => {
    const game = new NoteGame()
    let steps = 0
    game.step = () => { steps += 1 }
    await serve({ make_world: () => game })
    const from = performance.now()
    await sleep(2000)
    const expected = ((performance.now() - from) * 30) / 1000
    expect(Math.abs(steps - expected)).toBeLessThanOrEqual(2)
    const stall = (ms: number): void => {
      const end = performance.now() + ms
      while (performance.now() < end);
    }
    let before = steps
    stall(100)
    await sleep(5)
    expect(steps - before).toBeGreaterThanOrEqual(3)
    expect(steps - before).toBeLessThanOrEqual(4)
    before = steps
    stall(1000)
    await sleep(5)
    expect(steps - before).toBe(5)
  })

  test('a flood from one connection does not hold up the ticks', async () => {
    const game = new NoteGame()
    let steps = 0
    let seen = 0
    game.step = () => { steps += 1 }
    game.on_message = () => { seen += 1 }
    const port = await serve({ make_world: () => game })
    const c = await upgraded(port)
    const flood = Buffer.concat(Array.from({ length: 200_000 }, () => frame(true, BINARY, [1])))
    // Making the flood held up this process, server and all: let the ticks owed for that go by.
    await sleep(50)
    const before = steps
    const from = performance.now()
    c.send(flood)
    await until(() => seen === 200_000, 20_000)
    const expected = ((performance.now() - from) * 30) / 1000
    expect(Math.abs(steps - before - expected)).toBeLessThanOrEqual(3)
  })

  test('stopping says goodbye with 1001 and lets go of the port', async () => {
    const server = new GameServer({ root: '/nonexistent', log: () => {} })
    const port = await server.listen(0, '127.0.0.1')
    const c = await upgraded(port)
    const idle = new RawClient(port)
    await sleep(50)
    const stopped = server.stop()
    expect(await c.close_code()).toBe(1001)
    await until(() => idle.ended)
    // It does not wait for a peer that keeps its own side open for more than a second.
    await stopped
    const late = new RawClient(port)
    await until(() => late.ended)
    expect(late.text()).toBe('')
  })
})
