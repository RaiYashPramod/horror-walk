import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Mesh } from '../src/voice/mesh'
import { decodeSignal, encodeSignal, type Signal } from '../src/voice/signal'
import { FakePc, FakeStream } from './fakeRtc'

const ME = '0123456789abcdef'
const YOU = 'fedcba9876543210'

describe('what is said', () => {
  it.each<Signal>([
    { t: 'hi', me: ME, n: 0 }, { t: 'hi', me: ME, n: 3, re: true }, { t: 'bye', me: ME }, { t: 'again', me: ME, you: YOU, n: 1 },
    { t: 'offer', me: ME, you: YOU, n: 1, sdp: 'v=0' }, { t: 'answer', me: ME, you: YOU, n: 1, sdp: 'v=0' },
    { t: 'ice', me: ME, you: YOU, n: 1, c: [{ candidate: 'x', sdpMid: null, sdpMLineIndex: 0 }] },
  ])('arrives as it was: $t', (m) => expect(decodeSignal(encodeSignal(m)!)).toEqual(m))

  it.each([
    '', '{', 'null', '7', '[]', '{"t":"hi"}', `{"t":"hi","me":"${ME}"}`, `{"t":"hi","me":"${ME}","n":-1}`, `{"t":"hi","me":"x","n":0}`,
    `{"t":"offer","me":"${ME}","n":1,"sdp":"v"}`, `{"t":"offer","me":"${ME}","you":"${YOU}","n":1}`, `{"t":"what","me":"${ME}","you":"${YOU}","n":1}`,
    `{"t":"ice","me":"${ME}","you":"${YOU}","n":1,"c":[7]}`, `{"t":"ice","me":"${ME}","you":"${YOU}","n":1,"c":[${Array(65).fill('{"candidate":"","sdpMid":"0","sdpMLineIndex":0}')}]}`,
  ])('is nothing if it makes no sense: %s', (text) => expect(decodeSignal(new TextEncoder().encode(text))).toBeNull())

  it('is not sent if it is too long for the server', () => {
    expect(encodeSignal({ t: 'offer', me: ME, you: YOU, n: 1, sdp: 'x'.repeat(16384) })).toBeNull()
  })
})

/** The server: passes on what is for somebody who is connected. */
const online = new Map<number, Mesh>()
let said: { from: number; to: number; m: Signal }[]
/** Lets a message through, or not. */
let passes: (m: Signal) => boolean
/** Whether the browser refuses the list of servers. */
let refused: (config: RTCConfiguration) => boolean
const streams = new Map<string, unknown>()

class Player {
  mesh: Mesh
  track: unknown
  pcs: FakePc[] = []
  constructor(readonly id: number) {
    this.track = `voice of ${id}`
    this.mesh = this.open()
  }
  open(): Mesh {
    const self = this
    const mesh: Mesh = new Mesh(this.id, {
      send: (to, payload) => {
        const m = decodeSignal(payload)!
        if (online.get(this.id) !== mesh) return
        said.push({ from: this.id, to, m })
        if (passes(m)) setTimeout(() => online.get(to)?.receive(this.id, payload), 20)
      },
      servers: async () => [{ urls: 'stun:x' }],
      makePc: (config) => {
        if (refused(config)) throw new SyntaxError('bad address')
        const pc = new FakePc(config)
        this.pcs.push(pc)
        return pc as unknown as RTCPeerConnection
      },
      get track() {
        return self.track as MediaStreamTrack
      },
      onStream: (id, stream) => void streams.set(`${this.id}<${id}`, stream),
    })
    return mesh
  }
  get states() {
    return Array.from(this.mesh.peers, ([id, p]) => `${id}:${p.link?.state ?? '-'}`).join(' ')
  }
}

const settle = (ms = 1000) => vi.advanceTimersByTimeAsync(ms)
const roster = (...players: Player[]) => {
  for (const p of players) online.set(p.id, p.mesh)
  for (const p of players) p.mesh.setPlayers(players.map((q) => q.id), false)
}
const count = (t: Signal['t']) => said.filter((s) => s.m.t === t).length

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('MediaStream', FakeStream)
  vi.spyOn(console, 'debug').mockImplementation(() => {})
  online.clear()
  streams.clear()
  said = []
  passes = () => true
  refused = () => false
  FakePc.works = true
})
afterEach(() => {
  for (const mesh of online.values()) mesh.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the mesh', () => {
  it('connects everybody with everybody once, the lower id offering', async () => {
    const all = [0, 1, 2, 3].map((id) => new Player(id))
    roster(...all)
    await settle()
    expect(all.map((p) => p.states)).toEqual(['1:connected 2:connected 3:connected', '0:connected 2:connected 3:connected', '0:connected 1:connected 3:connected', '0:connected 1:connected 2:connected'])
    expect(FakePc.all.size && all.map((p) => p.pcs.length)).toEqual([3, 3, 3, 3])
    expect([count('offer'), count('answer')]).toEqual([6, 6])
    expect(said.filter((s) => s.m.t === 'offer').every((s) => s.from < s.to)).toBe(true)
    // Far below what the server lets through at once.
    for (const p of all) expect(said.filter((s) => s.from === p.id).length).toBeLessThan(30)
  })

  it('sends both ways, passes on candidates and the servers', async () => {
    const [a, b] = [new Player(0), new Player(1)]
    roster(a, b)
    await settle()
    for (const p of [a, b]) {
      expect(p.pcs[0]!.sending).toBe(`voice of ${p.id}`)
      expect(p.pcs[0]!.getTransceivers()[0].direction).toBe('sendrecv')
      expect(p.pcs[0]!.candidates).toHaveLength(1)
      expect(p.pcs[0]!.config.iceServers).toEqual([{ urls: 'stun:x' }])
    }
    expect([streams.get('0<1'), streams.get('1<0')].every((s) => s instanceof FakeStream)).toBe(true)
  })

  it('works without a microphone, and takes one later without another offer', async () => {
    const [a, b] = [new Player(0), new Player(1)]
    a.track = b.track = null
    roster(a, b)
    await settle()
    expect([a.states, b.states, b.pcs[0]!.sending]).toEqual(['1:connected', '0:connected', null])
    b.track = 'late'
    b.mesh.updateTrack()
    await settle()
    expect(b.pcs[0]!.sending).toBe('late')
    expect(count('offer')).toBe(1)
  })

  it('lets go of whoever leaves, and connects to who comes in their place', async () => {
    const [a, b, c] = [new Player(0), new Player(1), new Player(2)]
    roster(a, b, c)
    await settle()
    online.delete(1)
    roster(a, c)
    expect([a.states, a.pcs[0]!.connectionState, streams.get('0<1')]).toEqual(['2:connected', 'closed', null])
    const other = new Player(1)
    roster(a, other, c)
    await settle()
    expect([a, other, c].map((p) => p.states)).toEqual(['2:connected 1:connected', '0:connected 2:connected', '0:connected 1:connected'])
  })

  it.each([0, 1])('connects anew when player %i comes back with a new page', async (id) => {
    const players = [new Player(0), new Player(1)]
    roster(...players)
    await settle()
    const back = (players[id] = new Player(id))
    roster(...players)
    await settle()
    expect(players.map((p) => p.states)).toEqual(['1:connected', '0:connected'])
    expect(back.pcs).toHaveLength(1)
    expect(players[1 - id]!.pcs.map((pc) => pc.connectionState)).toEqual(['closed', 'connected'])
  })

  it('leaves a good connection alone when the way to the server was lost for a moment', async () => {
    const [a, b] = [new Player(0), new Player(1)]
    roster(a, b)
    await settle(5000)
    a.mesh.setPlayers([0, 1], true)
    b.mesh.setPlayers([0, 1], false)
    await settle(60_000)
    expect([a.pcs.length, b.pcs.length, a.states]).toEqual([1, 1, '1:connected'])
  })

  it.each([0, 1])('connects anew when the others had given player %i up meanwhile', async (id) => {
    const players = [new Player(0), new Player(1)]
    roster(...players)
    await settle(5000)
    const [away, stayed] = [players[id]!, players[1 - id]!]
    online.delete(id)
    stayed.mesh.setPlayers([stayed.id], false)
    await settle(5000)
    online.set(id, away.mesh)
    stayed.mesh.setPlayers([0, 1], false)
    away.mesh.setPlayers([0, 1], true)
    await settle()
    expect(players.map((p) => p.states)).toEqual(['1:connected', '0:connected'])
  })

  it('has nothing to do with whoever has voice off, until they turn it on', async () => {
    const [a, b] = [new Player(0), new Player(1)]
    online.set(0, a.mesh)
    a.mesh.setPlayers([0, 1], false)
    await settle(60_000)
    expect([a.states, a.pcs.length, said.length]).toEqual(['1:-', 0, 1])
    roster(a, b)
    await settle()
    expect(a.states).toBe('1:connected')
    b.mesh.close()
    await settle()
    expect([a.states, streams.get('0<1'), a.pcs.length]).toEqual(['1:-', null, 1])
  })
})

describe('mending', () => {
  const pair = async () => {
    const [a, b] = [new Player(0), new Player(1)]
    roster(a, b)
    await settle(5000)
    return [a, b] as const
  }

  it('first looks for another way between the same two', async () => {
    const [a, b] = await pair()
    for (const p of [a, b]) p.pcs[0]!.go('failed')
    await settle()
    expect(a.pcs[0]!.offered).toEqual([undefined, { iceRestart: true }])
    expect([a.pcs.length, b.pcs.length, a.states, b.states]).toEqual([1, 1, '1:connected', '0:connected'])
  })

  it('waits a moment for one that is only disturbed', async () => {
    const [a] = await pair()
    a.pcs[0]!.go('disconnected')
    await settle(3000)
    a.pcs[0]!.go('connected')
    await settle(20_000)
    expect(count('offer')).toBe(1)
    a.pcs[0]!.go('disconnected')
    await settle(5000)
    expect(count('offer')).toBe(2)
  })

  it('makes a new one if that does not help, less often as time goes on', async () => {
    const [a, b] = await pair()
    FakePc.works = false
    for (const p of [a, b]) p.pcs[0]!.go('failed')
    await settle(300_000)
    const tries = a.pcs.length
    expect(tries).toBeGreaterThan(5)
    expect(tries).toBeLessThan(25)
    FakePc.works = true
    await settle(35_000)
    expect([a.states, b.states]).toEqual(['1:connected', '0:connected'])
  })

  it.each(['offer', 'answer', 'hi'] as const)('gets over a lost %s', async (type) => {
    let lost = 0
    passes = (m) => m.t !== type || lost++ > 0
    const [a, b] = await pair()
    await settle(15_000)
    expect([a.states, b.states]).toEqual(['1:connected', '0:connected'])
  })

  it('goes on with public servers if the browser refuses the list', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    refused = ({ iceServers }) => iceServers![0]!.urls === 'stun:x'
    const [a, b] = await pair()
    expect([a.states, b.states]).toEqual(['1:connected', '0:connected'])
    expect(a.pcs[0]!.config.iceServers).toEqual([{ urls: 'stun:stun.l.google.com:19302' }])
  })

  it.each([0, 1])('does not wait for its time once player %i is back, if it broke with the way to the server', async (id) => {
    const players = await pair()
    online.delete(id)
    for (const p of players) p.pcs[0]!.go('failed')
    await settle(5000)
    online.set(id, players[id]!.mesh)
    players[id]!.mesh.setPlayers([0, 1], true)
    await settle()
    expect(players.map((p) => p.states)).toEqual(['1:connected', '0:connected'])
  })

  it('asks for another when only the one who does not offer has noticed', async () => {
    const [a, b] = await pair()
    b.pcs[0]!.go('failed')
    await settle()
    expect(count('again')).toBe(1)
    expect([a.states, b.states, a.pcs.length]).toEqual(['1:connected', '0:connected', 2])
  })
})

describe('strangers', () => {
  it('get nowhere with what is not from the session one talks to, or not from a player', async () => {
    const [a, b] = [new Player(0), new Player(1)]
    roster(a, b)
    await settle(5000)
    const mine = said.find((s) => s.from === 0)!.m.me
    const theirs = said.find((s) => s.from === 1)!.m.me
    const tell = (from: number, m: Signal) => a.mesh.receive(from, encodeSignal(m)!)
    tell(1, { t: 'bye', me: ME })
    tell(3, { t: 'hi', me: ME, n: 0 })
    tell(1, { t: 'again', me: theirs, you: YOU, n: 1 })
    // Only the lower id offers.
    tell(1, { t: 'offer', me: theirs, you: mine, n: 9, sdp: 'x' })
    a.mesh.receive(1, Uint8Array.of(1, 2, 3))
    await settle()
    expect([a.states, a.pcs.length]).toEqual(['1:connected', 1])
  })
})
