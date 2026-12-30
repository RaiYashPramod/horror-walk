import { beforeEach, describe, expect, it, vi } from 'vitest'
import { direct, OPENING, screenFor, shutterRaised, type Stage } from '../src/game/director'
import { Session, type Link } from '../src/game/session'
import { ClockSync } from '../src/net/clock'
import { PF_ALIVE, PF_CAUGHT, PF_CONNECTED, type ClientMsg, type GameEvent, type ServerMsg, type Snapshot } from '../src/net/codec'
import type { SocketStatus } from '../src/net/socket'
import type { Input } from '../src/sim/types'
import type { MallMap } from '../src/sim/map'
import { mapParts, playerSnap, room, snapshot } from './fakeNet'

const STEP = 1000 / 30

class FakeLink implements Link {
  onMessage: (m: ServerMsg) => void = () => {}
  onStatus: (s: SocketStatus) => void = () => {}
  status: SocketStatus = 'open'
  readonly clock = new ClockSync()
  readonly sent: Input[] = []
  send(m: ClientMsg): void {
    // The session reuses its message object.
    if (m.t === 'input') this.sent.push({ ...m.inp })
  }
  readonly reconnect = vi.fn()
  go(s: SocketStatus): void {
    this.status = s
    this.onStatus(s)
  }
}

let link: FakeLink
let session: Session
let now: number
/** Whether the page was hidden during the last gap. */
let hidden: boolean
const forward = (seq: number, viewTick: number): Input => ({ seq, viewTick, mx: 0, mz: 127, yaw: 0, pitch: 0, buttons: 0 })
const run = (steps: number) => {
  for (let i = 0; i < steps; i++) session.advance((now += STEP), forward)
}
const hello = (phase = 0) => link.onMessage({ t: 'welcome', ver: 2, playerId: 0, tick: 0, tickHz: 30, snapHz: 15, phase, seedLo: 1, flickerSeed: 5 })
const sendMap = (map: MallMap) => mapParts(map).forEach((data) => link.onMessage({ t: 'mapData', data }))
const HALL = room(40)
/** As the server greets: the map follows at once. */
const welcome = (phase = 0) => {
  hello(phase)
  sendMap(HALL)
}
const snap = (tick: number, x: number, z: number, over: Partial<Snapshot> = {}, flags = PF_ALIVE | PF_CONNECTED) =>
  link.onMessage({ t: 'snapshot', snap: snapshot(tick, [playerSnap(0, x, z, { flags })], { phase: 0, ...over }) })
const seqs = () => link.sent.map((i) => i.seq)

beforeEach(() => {
  link = new FakeLink()
  hidden = false
  session = new Session(link, () => hidden)
  now = 0
  session.advance(0, forward)
})

describe('Session', () => {
  it('sends nothing until a snapshot has placed the player, then numbers inputs from 1', () => {
    run(3)
    welcome()
    run(3)
    expect(session.controlling).toBe(false)
    expect(link.sent).toEqual([])
    snap(2, 10, 10)
    run(3)
    expect(seqs()).toEqual([1, 2, 3])
    expect(session.self!.pos.z).toBeCloseTo(10 + 3 * (2.2 / 30), 3)
  })

  it('starts over after a reconnect', () => {
    welcome()
    snap(50, 10, 10)
    run(5)
    link.go('reconnecting')
    expect([session.joined, session.controlling]).toEqual([false, false])
    run(5)
    link.go('open')
    run(5)
    expect(seqs()).toEqual([1, 2, 3, 4, 5])
    welcome()
    // Even from a server whose ticks started over.
    snap(4, 20, 20)
    run(2)
    expect(seqs()).toEqual([1, 2, 3, 4, 5, 1, 2])
    expect(session.self!.pos.x).toBe(20)
    expect(session.view(now)!.players[0]).toMatchObject({ x: 20 })
  })

  it('does not send a backlog after the page was hidden, and goes on from the next snapshot', () => {
    welcome()
    snap(2, 10, 10)
    run(4)
    now += 60_000
    hidden = true
    session.advance(now, forward)
    hidden = false
    run(3)
    expect(link.sent).toHaveLength(4)
    expect(session.predictor!.pending).toBe(4)
    snap(1800, 12, 14, { ackSeq: 4 })
    expect(session.predictor!.pending).toBe(0)
    run(1)
    expect(seqs()).toEqual([1, 2, 3, 4, 5])
    expect(session.self!.pos).toMatchObject({ x: 12 })
  })

  it('ignores snapshots older than the last', () => {
    welcome()
    snap(10, 10, 10)
    snap(8, 30, 30, { phase: 2 })
    expect(session.state.phase).toBe(0)
    expect(session.predictor!.renderPos(1).x).toBe(10)
  })

  it('stops the player who is out of the round and lets them walk again in the lobby', () => {
    welcome()
    snap(2, 10, 10, { phase: 2 })
    run(2)
    snap(4, 10, 10.1, { phase: 2, ackSeq: 2 }, PF_CAUGHT | PF_CONNECTED)
    run(4)
    expect(session.controlling).toBe(false)
    expect(seqs()).toEqual([1, 2])
    snap(20, 5, 5, { ackSeq: 2 }, PF_CONNECTED)
    run(1)
    expect(seqs()).toEqual([1, 2, 3])
    expect(session.self!.pos.x).toBe(5)
  })

  it('stands still while frozen', () => {
    welcome()
    snap(2, 10, 10, { phase: 2 })
    session.frozen = true
    run(4)
    expect(link.sent).toEqual([])
  })

  it('reports changes of phase and outcome but not every snapshot', () => {
    welcome()
    const changed = vi.fn()
    session.onChange = changed
    snap(2, 10, 10, {}, PF_CONNECTED)
    snap(4, 10, 10, {}, PF_CONNECTED)
    expect(changed).not.toHaveBeenCalled()
    snap(6, 10, 10, { phase: 2 })
    snap(8, 10, 10, { phase: 2 }, PF_CAUGHT | PF_CONNECTED)
    expect(changed).toHaveBeenCalledTimes(2)
    link.onMessage({ t: 'reject', reason: 1 })
    expect(session.rejectReason).toBe(1)
    expect(changed).toHaveBeenCalledTimes(3)
  })

  it('forgets why it was refused once it asks again', () => {
    link.onMessage({ t: 'reject', reason: 1 })
    link.go('rejected')
    expect(session.rejectReason).toBe(1)
    link.go('connecting')
    expect(session.rejectReason).toBeNull()
  })

  it('waits for the map, whatever snapshots come first', () => {
    hello()
    snap(2, 10, 10)
    run(3)
    expect([session.joined, session.entered, session.controlling]).toEqual([true, false, false])
    sendMap(HALL)
    run(1)
    expect([session.entered, session.controlling]).toEqual([true, false])
    snap(4, 10, 10)
    run(2)
    expect(seqs()).toEqual([1, 2])
  })

  it('starts afresh on a new map, but numbers inputs on', () => {
    welcome()
    snap(2, 10, 10)
    run(4)
    session.view(now)
    const { predictor } = session
    const changed = vi.fn()
    session.onChange = changed
    sendMap(room(10))
    expect(changed).toHaveBeenCalledOnce()
    expect(session.predictor).not.toBe(predictor)
    expect(session.view(now)).toBeNull()
    run(3)
    expect(session.controlling).toBe(false)
    expect(link.sent).toHaveLength(4)
    snap(4, 3, 3, { ackSeq: 4 })
    run(2)
    expect(seqs()).toEqual([1, 2, 3, 4, 5, 6])
    expect(session.self!.pos.x).toBe(3)
    // The new room ends at 9.5 m, the old one far beyond.
    run(120)
    expect(session.self!.pos.z).toBeLessThanOrEqual(9.2 + 1e-5)
  })

  it('does not go on with the old map after a reconnect', () => {
    welcome()
    snap(2, 10, 10)
    link.go('reconnecting')
    link.go('open')
    hello()
    snap(4, 10, 10)
    run(2)
    expect([session.entered, session.controlling]).toEqual([false, false])
  })

  it('connects anew when the map cannot be used', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    hello()
    link.onMessage({ t: 'mapData', data: { part: 0, parts: 1, head: null, runs: new Uint8Array(0) } })
    expect(link.reconnect).toHaveBeenCalledOnce()
    expect([session.entered, session.state.badMap]).toEqual([false, true])
    // The next one is good, but comes in parts: nothing is wrong when only some are here.
    link.go('reconnecting')
    link.go('open')
    hello()
    mapParts(HALL, 3).forEach((data) => link.onMessage({ t: 'mapData', data }))
    expect(link.reconnect).toHaveBeenCalledOnce()
    expect(session.entered).toBe(true)
    warn.mockRestore()
  })

  it('predicts with the doors as they are', () => {
    welcome()
    snap(2, 10, 19.4, { doors: { gate: true, exit: false } })
    expect(session.state.doors).toEqual({ gate: true, exit: false })
    const step = vi.spyOn(session.predictor!, 'step')
    run(1)
    expect(step.mock.calls[0]![1]).toEqual({ gate: true, exit: false })
  })

  it('uses shared time only once the clock is synced', () => {
    expect(session.sharedMs(1234)).toBe(1234)
    for (let i = 1; i <= 3; i++) link.clock.onPong(i, 1000 * i, 1000 * i + 90_000, 30 * i + 2700, 1000 * i)
    expect(session.sharedMs(4000)).toBeCloseTo(94_000, 3)
  })

  it('keeps shared time running through a reconnect', () => {
    for (let i = 1; i <= 3; i++) link.clock.onPong(i, 1000 * i, 1000 * i + 90_000, 30 * i + 2700, 1000 * i)
    session.sharedMs(3000)
    link.clock.reset()
    expect(session.sharedMs(4000)).toBeCloseTo(94_000, 3)
  })
})

describe('what is staged of a session', () => {
  const ALIVE = PF_ALIVE | PF_CONNECTED
  const OUT = PF_CAUGHT | PF_CONNECTED
  let stage: Stage
  const event = (ev: GameEvent) => link.onMessage({ t: 'event', ev })
  /** One animation frame, `ms` after the last. */
  const frame = (ms = STEP) => {
    session.advance((now += ms), forward)
    session.sharedMs(now)
    stage = direct(stage, session.observe(now))
    session.frozen = stage.scene !== null
  }
  /** The page was out of sight, and this is the first frame back. */
  const away = (ms: number) => {
    hidden = true
    frame(ms)
    hidden = false
  }
  const sync = () => {
    for (let i = 1; i <= 3; i++) link.clock.onPong(i, now, now, Math.round(now / STEP), now)
  }
  const tick = () => Math.round(now / STEP)
  const screen = () => screenFor({
    now, touch: false, scene: stage.scene, joined: session.joined, entered: session.entered, status: link.status, closeReason: null, rejectReason: null, badMap: session.state.badMap,
    phase: session.state.phase, outcome: session.state.myOutcome(), countdown: session.state.countdown, names: [], results: session.state.results, choice: true,
  }).kind
  const wholeRound = () => {
    event({ kind: 'countdown', seconds: 1 })
    snap(tick() + 100, 10, 10, { phase: 1 }, PF_CONNECTED)
    snap(tick() + 200, 10, 10, { phase: 2 }, ALIVE)
    event({ kind: 'lightsFail', stage: 1 })
    event({ kind: 'caught', player: 0 })
    snap(tick() + 300, 10, 10, { phase: 3 }, OUT)
    link.onMessage({ t: 'results', rows: [], teamScore: 0 })
  }

  beforeEach(() => {
    stage = OPENING
    now = 1000
    session.advance(now, forward)
    sync()
    welcome()
    snap(tick(), 10, 10, {}, PF_CONNECTED)
    frame()
    frame()
  })

  it('stages nothing of a whole round that passed while hidden in the lobby', () => {
    wholeRound()
    snap(tick() + 1800, 10, 10, { phase: 0 }, PF_CONNECTED)
    for (let i = 0; i < 90; i++) {
      hidden = i === 0
      frame(i ? STEP : 60_000)
      expect(stage).toMatchObject({ scene: null, shutterFrom: null, failing: null })
      expect(shutterRaised(false, session.state.phase, stage.shutterFrom, now)).toBe(0)
      expect(screen()).toBe('lobby')
      snap(tick(), 10, 10, { phase: 0 }, PF_CONNECTED)
    }
    expect(session.controlling).toBe(true)
  })

  it('does not play a catch that happened while hidden, with the round still on', () => {
    snap(tick(), 10, 10, { phase: 2 }, ALIVE)
    frame()
    event({ kind: 'caught', player: 0 })
    snap(tick() + 1800, 10, 10, { phase: 2 }, OUT)
    away(60_000)
    snap(tick(), 10, 10, { phase: 2 }, OUT)
    frame()
    frame()
    expect(stage.scene).toBeNull()
    expect(screen()).toBe('spectating')
  })

  it('also when the browser hands the messages over only after the first frame back', () => {
    const then = tick()
    away(60_000)
    event({ kind: 'countdown', seconds: 1 })
    snap(then + 200, 10, 10, { phase: 2 }, ALIVE)
    event({ kind: 'caught', player: 0 })
    snap(then + 300, 10, 10, { phase: 2 }, OUT)
    frame()
    expect(stage.scene).toBeNull()
    snap(tick(), 10, 10, { phase: 2 }, OUT)
    frame()
    frame()
    expect(stage.scene).toBeNull()
    expect(screen()).toBe('spectating')
  })

  it('plays a live catch, and the next one after a gap', () => {
    snap(tick(), 10, 10, { phase: 2 }, ALIVE)
    frame()
    event({ kind: 'caught', player: 0 })
    frame()
    expect(stage.scene?.kind).toBe('caught')
    away(60_000)
    expect(stage.scene).toBeNull()
    snap(tick(), 10, 10, { phase: 0 }, PF_CONNECTED)
    frame()
    snap(tick(), 10, 10, { phase: 2 }, ALIVE)
    frame()
    event({ kind: 'caught', player: 0 })
    frame()
    expect(stage.scene?.kind).toBe('caught')
  })

  it('keeps a scene going through a long frame before the player’s eyes', () => {
    snap(tick(), 10, 10, { phase: 2 }, ALIVE)
    frame()
    event({ kind: 'caught', player: 0 })
    frame()
    const { scene, epoch } = stage
    snap(tick() + 45, 10, 10, { phase: 2 }, OUT)
    frame(1500)
    expect(stage.scene).toBe(scene)
    expect(stage.epoch).toBe(epoch)
  })

  it('plays a catch that arrives just after such a frame', () => {
    snap(tick(), 10, 10, { phase: 2 }, ALIVE)
    frame()
    frame(1500)
    expect(session.controlling).toBe(true)
    event({ kind: 'caught', player: 0 })
    snap(tick(), 10, 10, { phase: 2 }, OUT)
    frame()
    expect(stage.scene?.kind).toBe('caught')
  })

  it('shows none that happened during 5 s out of sight, and goes straight on', () => {
    snap(tick(), 10, 10, { phase: 2 }, ALIVE)
    frame()
    event({ kind: 'caught', player: 0 })
    snap(tick() + 100, 10, 10, { phase: 2 }, OUT)
    away(5000)
    snap(tick(), 10, 10, { phase: 2 }, OUT)
    frame()
    frame()
    expect(stage.scene).toBeNull()
    expect(screen()).toBe('spectating')
  })

  it.each([
    ['a lost connection', () => link.go('reconnecting')],
    ['a new one', () => welcome(2)],
    ['a new map', () => sendMap(room(10))],
  ])('ends a scene on %s, and does not start it again', (_, interrupt) => {
    snap(tick(), 10, 10, { phase: 2 }, ALIVE)
    frame()
    event({ kind: 'caught', player: 0 })
    frame()
    interrupt()
    frame()
    expect(stage.scene).toBeNull()
    expect(session.frozen).toBe(false)
    link.go('open')
    welcome(2)
    snap(tick(), 10, 10, { phase: 2 }, OUT)
    frame()
    frame()
    expect(stage.scene).toBeNull()
    expect(screen()).toBe('spectating')
  })

  it('says that the round is over to whoever reconnects after the results were sent', () => {
    link.go('reconnecting')
    expect(screen()).toBe('reconnecting')
    link.go('open')
    welcome(3)
    snap(tick(), 10, 10, { phase: 3 }, OUT)
    frame()
    expect(screen()).toBe('roundOver')
  })
})

it('tells voice who is there and what they say, and nothing else', () => {
  const heard: string[] = []
  session.onPeers = (m) => heard.push(m.t)
  session.onChange = vi.fn()
  welcome()
  link.onMessage({ t: 'roster', players: [{ id: 0, name: 'ana' }] })
  vi.mocked(session.onChange).mockClear()
  link.onMessage({ t: 'signal', from: 1, data: Uint8Array.of(1) })
  snap(2, 5, 5)
  expect(heard).toEqual(['welcome', 'roster', 'signal'])
})
