// The STUN and TURN servers for voice. Cloudflare is a function here: nothing leaves this machine.
import { describe, expect, test } from 'vitest'
import { chosen_turn, ice_source, type IceServer, type TurnConfig } from '../src/ice.ts'
import { get, public_dir, serve } from './net_helpers.ts'

const STUN = { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }
const TURN = { MALL_TURN_URLS: 'turn:a.example:80, turns:a.example:443?transport=tcp', MALL_TURN_USERNAME: 'u', MALL_TURN_CREDENTIAL: 'secret' }
const FIXED = { urls: ['turn:a.example:80', 'turns:a.example:443?transport=tcp'], username: 'u', credential: 'secret' }
const CF = { MALL_CF_TURN_KEY_ID: 'key1', MALL_CF_TURN_API_TOKEN: 'token1' }
const chosen = (env: Record<string, string>): { turn: TurnConfig, warnings: string[] } => {
  const warnings: string[] = []
  return { turn: chosen_turn(env, (line) => warnings.push(line)), warnings }
}
const config = (env: Record<string, string>): TurnConfig => {
  const { turn, warnings } = chosen(env)
  expect(warnings).toEqual([])
  return turn
}

describe('the settings', () => {
  test('are none, a list with its login, or Cloudflare\'s key', () => {
    expect(config({})).toEqual({ fixed: [], cloudflare: null })
    expect(config({ MALL_TURN_URLS: '', MALL_CF_TURN_KEY_ID: '' })).toEqual({ fixed: [], cloudflare: null })
    expect(config({ ...TURN, ...CF })).toEqual({ fixed: [FIXED], cloudflare: { key_id: 'key1', api_token: 'token1' } })
  })

  test('may be pasted with quotes, spaces and the provider\'s STUN server', () => {
    const urls = ' "stun:s.example:80", "turn:a.example:80" ,\'turns:a.example:443?transport=tcp\', stuns:s.example, '
    expect(config({ MALL_TURN_URLS: urls, MALL_TURN_USERNAME: ' "u" ', MALL_TURN_CREDENTIAL: "'secret'" }).fixed).toEqual([FIXED])
    expect(config({ ...TURN, MALL_TURN_URLS: `"${TURN.MALL_TURN_URLS}"` }).fixed).toEqual([FIXED])
    expect(config({ MALL_TURN_URLS: 'stun:s.example:80' }).fixed).toEqual([])
    expect(config({ MALL_CF_TURN_KEY_ID: '"key1"', MALL_CF_TURN_API_TOKEN: ' token1\n' }).cloudflare).toEqual({ key_id: 'key1', api_token: 'token1' })
  })

  test.each([
    { ...TURN, MALL_TURN_CREDENTIAL: '' }, { ...TURN, MALL_TURN_USERNAME: '' }, { ...TURN, MALL_TURN_URLS: '' },
    { ...TURN, MALL_TURN_URLS: 'stun:secret.example' }, { ...TURN, MALL_TURN_URLS: 'https://secret.example' },
    { ...CF, MALL_CF_TURN_KEY_ID: '' }, { ...CF, MALL_CF_TURN_API_TOKEN: '' }, { ...CF, MALL_CF_TURN_KEY_ID: '../secret' },
    { ...CF, MALL_CF_TURN_API_TOKEN: 'secret\r\nX: y' },
  ])('are left out with one warning, which repeats none of it, when half is missing or wrong (%#)', (env) => {
    const { turn, warnings } = chosen(env)
    expect(turn).toEqual({ fixed: [], cloudflare: null })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).not.toMatch(/secret|token1/)
  })

  test('lose only the addresses that a browser would refuse', () => {
    const bad = ['turn:a:99999', 'turn:a:0', 'turn:', 'turn:a:b', 'turn:u@a', 'turn:a?transport=sctp', 'turn://a', 'turn:a b']
    const good = ['turn:a', 'TURN:a.example:3478', 'turns:[2001:db8::1]:443?transport=tcp']
    const { turn, warnings } = chosen({ ...TURN, MALL_TURN_URLS: [...bad, ...good].join(',') })
    expect(turn.fixed).toEqual([{ ...FIXED, urls: good }])
    expect(warnings).toEqual([expect.stringMatching(/^MALL_TURN_URLS: 8 of 11 /)])
  })

  test('that are half missing leave the other provider alone', () => {
    const { turn, warnings } = chosen({ ...TURN, MALL_TURN_CREDENTIAL: '', ...CF })
    expect([turn.fixed, turn.cloudflare?.key_id, warnings.length]).toEqual([[], 'key1', 1])
  })
})

describe('Cloudflare', () => {
  const answer = {
    iceServers: [
      { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
      { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp'], username: 'cu', credential: 'cc' },
    ],
  }
  const minted: IceServer[] = [
    { urls: ['stun:stun.cloudflare.com:3478'] },
    { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'cu', credential: 'cc' },
  ]
  const rig = (respond: () => Response) => {
    const calls: { url: string, init: RequestInit }[] = []
    const log: string[] = []
    let t = 0n
    const source = ice_source(config({ ...TURN, ...CF }), {
      log: (line) => log.push(line), now: () => t,
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init! })
        return respond()
      },
    })
    return { calls, log, source, advance: (s: number) => { t += BigInt(s) * 1_000_000_000n } }
  }

  test('is asked as its documentation says, once for everybody in ten minutes', async () => {
    const { calls, source, advance, log } = rig(() => Response.json(answer, { status: 201 }))
    const all = await Promise.all([source(), source(), source()])
    for (const servers of all) expect(servers).toEqual([STUN, FIXED, ...minted])
    expect(calls).toHaveLength(1)
    const { url, init } = calls[0]!
    expect(url).toBe('https://rtc.live.cloudflare.com/v1/turn/keys/key1/credentials/generate-ice-servers')
    expect([init.method, init.headers, init.body]).toEqual([
      'POST', { Authorization: 'Bearer token1', 'Content-Type': 'application/json' }, '{"ttl":21600}'])
    advance(599)
    await source()
    expect(calls).toHaveLength(1)
    advance(1)
    await source()
    expect(calls).toHaveLength(2)
    expect(log).toEqual([])
  })

  test.each([
    ['a refusal', () => new Response('token1 is bad', { status: 403 }), 'status 403'],
    ['no answer', () => { throw new Error('token1') }, 'no answer'],
    ['nonsense', () => new Response('<token1>'), 'no answer'],
    ['no TURN server', () => Response.json({ iceServers: [null, { urls: 7 }] }), 'an answer without a TURN server'],
  ])('leaves the rest standing after %s, and is left alone for half a minute', async (_, respond, why) => {
    const { calls, log, source, advance } = rig(respond)
    expect(await source()).toEqual([STUN, FIXED])
    advance(29)
    await source()
    expect(calls).toHaveLength(1)
    expect(log).toEqual([`mall-server: no TURN credentials from Cloudflare: ${why}`])
    advance(1)
    await source()
    expect(calls).toHaveLength(2)
  })
})

describe('GET /ice', () => {
  const ask = async (port: number): Promise<[head: string, body: unknown]> => {
    const [head, body] = (await get(port, 'GET /ice?x=1 HTTP/1.1\r\nHost: x\r\n\r\n')).split('\r\n\r\n')
    return [head!, JSON.parse(body!)]
  }

  test('answers with public STUN and nothing else by itself, even beside a file of that name', async () => {
    const [head, body] = await ask(await serve({ root: public_dir({ ice: 'a file' }) }))
    expect(head).toMatch(/^HTTP\/1\.1 200 OK\r\nContent-Type: application\/json\r\nContent-Length: \d+\r\nCache-Control: no-store\r\n/)
    expect(body).toEqual({ iceServers: [STUN] })
  })

  test('answers with what is configured', async () => {
    const [, body] = await ask(await serve({ ice: ice_source(config(TURN)) }))
    expect(body).toEqual({ iceServers: [STUN, FIXED] })
  })
})
