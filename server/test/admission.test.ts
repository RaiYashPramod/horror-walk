// Who may open a game connection: the page's origin, and how many one address may have.
import { describe, expect, test } from 'vitest'
import { DEFAULT_ADMISSION, type Admission } from '../src/config.ts'
import { HANDSHAKE, NoteGame, RawClient, serve, until } from './net_helpers.ts'

const start = (admission: Partial<Admission> = {}, game = new NoteGame()): Promise<number> =>
  serve({ make_world: () => game, admission: { ...DEFAULT_ADMISSION, ...admission } })

/** Asks for an upgrade with these headers besides the usual ones (`Host: x`), and gives the status of the answer. */
async function ask(port: number, ...headers: string[]): Promise<{ status: string, client: RawClient }> {
  const client = new RawClient(port)
  client.send(HANDSHAKE.replace(/\r\n$/, headers.map((h) => `${h}\r\n`).join('') + '\r\n'))
  await until(() => client.text().includes('\r\n\r\n'))
  return { status: client.text().slice(9, 12), client }
}
const status = async (port: number, ...headers: string[]): Promise<string> => (await ask(port, ...headers)).status

describe('origin', () => {
  test('without a list only the page\'s own host may connect, and what names no origin', async () => {
    const port = await start({ max_per_addr: 100 })
    expect(await status(port)).toBe('101')
    expect(await status(port, 'Origin: http://x')).toBe('101')
    // Behind a proxy that ends TLS.
    expect(await status(port, 'Origin: https://X')).toBe('101')
    for (const other of ['https://evil.example', 'http://x.evil.example', 'http://x:81', 'null', '']) {
      expect(await status(port, `Origin: ${other}`)).toBe('403')
    }
  })

  test('the port is part of the host', async () => {
    const port = await start()
    const client = new RawClient(port)
    client.send(HANDSHAKE.replace('Host: x', 'Host: x:81\r\nOrigin: http://x:81'))
    await until(() => client.text().includes('\r\n\r\n'))
    expect(client.text()).toMatch(/^HTTP\/1\.1 101 /)
  })

  test('with a list only those on it may, and what names no origin', async () => {
    const port = await start({ origins: new Set(['https://a.example']), max_per_addr: 100 })
    expect(await status(port, 'Origin: https://a.example')).toBe('101')
    expect(await status(port)).toBe('101')
    for (const other of ['http://a.example', 'https://a.example:81', 'http://x']) {
      expect(await status(port, `Origin: ${other}`)).toBe('403')
    }
  })

  test('a refusal is a whole answer that ends the connection, and the game never hears of it', async () => {
    const game = new NoteGame()
    const { client } = await ask(await start({}, game), 'Origin: https://evil.example')
    expect(await client.end()).toBe(
      'HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 10\r\nConnection: close\r\n\r\nforbidden\n')
    expect(game.text()).toBe('')
  })
})

describe('connections per address', () => {
  test('the one over the limit is refused, until another has gone', async () => {
    const game = new NoteGame()
    const port = await start({}, game)
    const all = []
    for (let i = 0; i < 8; i++) all.push(await ask(port))
    expect(all.map((a) => a.status)).toEqual(Array(8).fill('101'))
    expect(await status(port)).toBe('429')
    all[0]!.client.socket.destroy()
    await until(() => game.notes.includes('C1'))
    expect(await status(port)).toBe('101')
    expect(await status(port)).toBe('429')
  })

  test('a proxy\'s headers count for nothing unless it is trusted', async () => {
    const port = await start({ max_per_addr: 1 })
    expect(await status(port, 'Fly-Client-IP: 1.1.1.1', 'X-Forwarded-For: 1.1.1.1')).toBe('101')
    expect(await status(port, 'Fly-Client-IP: 2.2.2.2', 'X-Forwarded-For: 2.2.2.2')).toBe('429')
  })

  test('behind a trusted proxy each client has its own limit', async () => {
    const port = await start({ max_per_addr: 1, trust_proxy: true })
    expect(await status(port, 'X-Forwarded-For: 1.1.1.1, 9.9.9.9')).toBe('101')
    expect(await status(port, 'X-Forwarded-For: 1.1.1.1')).toBe('429')
    expect(await status(port, 'X-Forwarded-For: 2.2.2.2, 9.9.9.9')).toBe('101')
    // Fly's own header goes before the other.
    expect(await status(port, 'Fly-Client-IP: 3.3.3.3', 'X-Forwarded-For: 1.1.1.1')).toBe('101')
    expect(await status(port, 'Fly-Client-IP: 3.3.3.3', 'X-Forwarded-For: 4.4.4.4')).toBe('429')
    // Without either, the connection's own.
    expect(await status(port)).toBe('101')
    expect(await status(port)).toBe('429')
  })
})
