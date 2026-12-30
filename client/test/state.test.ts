import { describe, expect, it, vi } from 'vitest'
import { dread, GameState, isPresent } from '../src/game/state'
import {
  decodeServer, PF_ALIVE, PF_CAUGHT, PF_CONNECTED, PF_ESCAPED, type GameEvent, type ServerMsg, type Snapshot,
} from '../src/net/codec'
import { MallMap } from '../src/sim/map'
import { mapParts, playerSnap, snapshot } from './fakeNet'

const ME = 2
const welcome = (phase = 0): ServerMsg => ({ t: 'welcome', ver: 2, playerId: ME, tick: 1, tickHz: 30, snapHz: 15, phase, seedLo: 1, flickerSeed: 77 })
const event = (ev: GameEvent): ServerMsg => ({ t: 'event', ev })
const snap = (over: Partial<Snapshot> = {}, flags = PF_ALIVE | PF_CONNECTED): ServerMsg => ({
  t: 'snapshot',
  snap: snapshot(10, [playerSnap(0, 1, 1), playerSnap(ME, 5, 6, { flags })], over),
})
// Two breakers, the second behind a wall from the first; a gate and an exit.
const rows = ['##########', '#PB.#B..##', '#...#...G#', '####.#####', '#E......##', '##########']
const map = MallMap.parse({ seed: 5, cell: 0.5, w: 10, h: 6, rows })
const arrive = (s: GameState, m = map, n = 1) => mapParts(m, n).forEach((data) => s.apply({ t: 'mapData', data }))

function joined(phase = 0): GameState {
  const s = new GameState()
  s.apply(welcome(phase))
  return s
}

describe('GameState', () => {
  it('knows who it is from Welcome', () => {
    expect(new GameState().me).toBeNull()
    expect(joined()).toMatchObject({ me: ME, flickerSeed: 77, phase: 0 })
  })

  it('takes phase, time and lights from snapshots', () => {
    const s = joined()
    s.apply(snap({ phase: 2, timeLeftS: 321, lightStage: 1 }))
    expect(s).toMatchObject({ phase: 2, timeLeftS: 321, lightStage: 1 })
    expect(s.self()).toMatchObject({ id: ME, x: 5 })
  })

  it.each(['before', 'after'])('takes a map that arrives %s Welcome, once it is whole', (when) => {
    const s = new GameState()
    if (when === 'after') s.apply(welcome())
    const [first, ...rest] = mapParts(map, 3)
    s.apply({ t: 'mapData', data: first! })
    expect([s.map, s.mapSeq]).toEqual([null, 0])
    for (const data of rest) s.apply({ t: 'mapData', data })
    if (when === 'before') s.apply(welcome())
    expect([s.map?.w, s.mapSeq]).toEqual([10, 1])
    expect(s.breakers).toEqual([{ pos: { x: 1.25, z: 0.75 }, thrown: false }, { pos: { x: 2.75, z: 0.75 }, thrown: false }])
  })

  it('forgets the old maze when another arrives', () => {
    const s = joined()
    arrive(s)
    s.apply(snap({ phase: 2, breakers: 3, needed: 2, doors: { gate: true, exit: true }, hold: 30 }))
    arrive(s, MallMap.parse({ seed: 6, cell: 0.5, w: 3, h: 3, rows: ['###', '#B#', '###'] }), 2)
    expect(s.mapSeq).toBe(2)
    expect(s.breakers).toEqual([{ pos: { x: 0.75, z: 0.75 }, thrown: false }])
    expect([s.doors, s.hold, s.players]).toEqual([{ gate: false, exit: false }, 0, []])
  })

  it('keeps the map it has when one cannot be used, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = joined()
    arrive(s)
    const [data] = mapParts(map)
    s.apply({ t: 'mapData', data: { ...data!, runs: Uint8Array.of(0, 35) } })
    expect([s.badMap, s.mapSeq, s.map?.w]).toEqual([true, 1, 10])
    const [first, second] = mapParts(map, 2)
    s.apply({ t: 'mapData', data: first! })
    expect(s.badMap).toBe(false)
    s.apply({ t: 'mapData', data: second! })
    expect([s.badMap, s.mapSeq]).toEqual([false, 2])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('warns once of cells it does not know', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const [data] = mapParts(map)
    joined().apply({ t: 'mapData', data: { ...data!, runs: Uint8Array.of(30, 0x3f, 30, 0x40) } })
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('takes breakers, doors and the hold from snapshots, changing breakers in place', () => {
    const s = joined()
    arrive(s)
    const { breakers } = s
    s.apply(snap({ phase: 2, breakers: 0b10, needed: 2, doors: { gate: true, exit: false }, hold: 30 }))
    expect(s).toMatchObject({ needed: 2, hold: 0.5, doors: { gate: true, exit: false } })
    expect(s.breakers).toBe(breakers)
    expect(breakers.map((b) => b.thrown)).toEqual([false, true])
  })

  it('says who threw which breaker last, until the next maze', () => {
    const s = joined()
    arrive(s)
    expect(s.lastThrown).toBeNull()
    s.apply(event({ kind: 'breakerThrown', breaker: 1, player: ME }))
    expect(s.breakers.map((b) => b.thrown)).toEqual([false, true])
    s.apply(snap({ phase: 2, breakers: 2 }))
    expect(s.lastThrown).toEqual({ breaker: 1, player: ME })
    arrive(s)
    expect(s.lastThrown).toBeNull()
  })

  it('reaches an unthrown breaker within 1.5 m with nothing in between, during the round', () => {
    const s = joined()
    expect(s.breakerInReach({ x: 1.25, z: 0.75 })).toBe(-1)
    arrive(s)
    const at = (phase: number, breakers = 0) => {
      s.apply(snap({ phase, breakers }))
      return (x: number, z: number) => s.breakerInReach({ x, z })
    }
    expect(at(0)(1.25, 0.75)).toBe(-1)
    expect(at(2)(1.25, 0.75)).toBe(0)
    // Nearer to breaker 0 than 1.5 m, but in the other room.
    expect(at(2)(2.6, 1.2)).toBe(1)
    expect(at(2, 0b10)(2.6, 1.2)).toBe(-1)
    expect(at(2)(2.25, 2.25)).toBe(-1)
  })

  it.each([
    ['lobby', 0, 0],
    ['lobby', 1, 0],
    ['inside', 2, PF_ALIVE],
    ['escaped', 2, PF_ESCAPED],
    ['escaped', 3, PF_ESCAPED],
    ['caught', 2, PF_CAUGHT],
    ['spectating', 2, 0],
  ] as const)('is %s in phase %i with flags %i', (outcome, phase, flags) => {
    const s = joined()
    s.apply(snap({ phase }, flags | PF_CONNECTED))
    expect(s.myOutcome()).toBe(outcome)
  })

  it('spectates when joining late, even before the first snapshot', () => {
    expect(joined(2).myOutcome()).toBe('spectating')
    expect(joined(0).myOutcome()).toBe('lobby')
  })

  it('makes names fit to show, and tells two of the same apart by their ids', () => {
    const s = new GameState()
    s.apply({ t: 'roster', players: [{ id: 2, name: 'Asha' }, { id: 0, name: '\u202eAsha\n' }, { id: 1, name: ' \0' }] })
    expect([...s.roster].map(([id, { name }]) => [id, name])).toEqual([[0, 'Asha'], [1, 'Player-2'], [2, 'Asha (2)']])
  })

  it('has the row of somebody who finished and left under their name, though their id is another’s by now', () => {
    const rows = [{ id: 0, outcome: 2, secondsLeft: 75 }, { id: 0, outcome: 4, secondsLeft: 0 }, { id: 1, outcome: 3, secondsLeft: 0 }]
    const names = (s: GameState) => {
      s.apply({ t: 'results', rows, teamScore: 175 })
      return s.results!.rows.map((r) => r.name)
    }
    const s = new GameState()
    s.apply({ t: 'welcome', ver: 2, playerId: 1, tick: 0, tickHz: 30, snapHz: 15, phase: 2, seedLo: 1, flickerSeed: 5 })
    s.apply({ t: 'roster', players: [{ id: 0, name: 'Asha' }, { id: 1, name: 'bo' }] })
    s.apply({ t: 'event', ev: { kind: 'escaped', player: 0, secondsLeft: 75 } })
    s.apply({ t: 'roster', players: [{ id: 1, name: 'bo' }, { id: 0, name: 'cy' }] })
    expect(names(s)).toEqual(['Asha', 'cy', 'bo'])
    // Even of the same name.
    s.apply({ t: 'roster', players: [{ id: 1, name: 'bo' }, { id: 0, name: 'Asha' }] })
    expect(names(s)).toEqual(['Asha', 'Asha (2)', 'bo'])
    // Whoever came after that has never heard of the first.
    const late = new GameState()
    late.apply({ t: 'roster', players: [{ id: 0, name: 'cy' }, { id: 1, name: 'bo' }] })
    expect(names(late)).toEqual(['—', 'cy', 'bo'])
  })

  it('has a row of their own for each of several who had one id, whoever of them was seen to finish', () => {
    const rows = [{ id: 0, outcome: 3, secondsLeft: 0 }, { id: 0, outcome: 3, secondsLeft: 0 }, { id: 1, outcome: 2, secondsLeft: 9 }]
    const both = new GameState()
    const last = new GameState()
    both.apply({ t: 'roster', players: [{ id: 0, name: 'Asha' }, { id: 1, name: 'bo' }] })
    both.apply({ t: 'event', ev: { kind: 'caught', player: 0 } })
    for (const s of [both, last]) {
      s.apply({ t: 'roster', players: [{ id: 0, name: 'cy' }, { id: 1, name: 'bo' }] })
      s.apply({ t: 'event', ev: { kind: 'joined', player: 0 } })
      s.apply({ t: 'event', ev: { kind: 'caught', player: 0 } })
      s.apply({ t: 'results', rows, teamScore: 109 })
    }
    expect([both, last].map((s) => s.results!.rows.map((r) => r.name))).toEqual([['Asha', 'cy', 'bo'], ['—', 'cy', 'bo']])
  })

  it('keeps results with the names of the time', () => {
    const s = joined()
    s.apply({ t: 'roster', players: [{ id: 0, name: 'ana' }] })
    s.apply({ t: 'results', rows: [{ id: 0, outcome: 2, secondsLeft: 75 }, { id: 1, outcome: 3, secondsLeft: 0 }], teamScore: 175 })
    s.apply({ t: 'roster', players: [] })
    s.apply(snap({ phase: 3 }))
    expect(s.results).toEqual({
      rows: [{ id: 0, name: 'ana', secondsLeft: 75, outcome: 2 }, { id: 1, name: '—', secondsLeft: 0, outcome: 3 }],
      teamScore: 175,
    })
    s.apply(snap({ phase: 0 }))
    expect(s.results).toBeNull()
  })

  it('hands each event over once, and forgets them with the connection', () => {
    const s = joined()
    s.apply(event({ kind: 'countdown', seconds: 5 }))
    s.apply(event({ kind: 'caught', player: 1 }))
    expect(s.countdown).toBe(5)
    expect(s.drainEvents().map((e) => e.kind)).toEqual(['countdown', 'caught'])
    expect(s.drainEvents()).toEqual([])
    s.apply(event({ kind: 'caught', player: ME }))
    s.apply(welcome())
    expect(s.drainEvents()).toEqual([])
  })

  it('ignores what the codec could not read', () => {
    const s = joined()
    const before = JSON.stringify(s)
    s.apply(null)
    s.apply(decodeServer(Uint8Array.of(0xff, 1, 2)))
    s.apply({ t: 'pong', nonce: 1, clientMs: 1, serverMs: 1, tick: 1 })
    expect(JSON.stringify(s)).toBe(before)
  })
})

describe('isPresent', () => {
  it('draws people in the mall or waiting outside, not those out of the round', () => {
    expect(isPresent(PF_ALIVE, 2)).toBe(true)
    expect(isPresent(0, 0)).toBe(true)
    expect(isPresent(0, 2)).toBe(false)
    expect(isPresent(PF_CAUGHT, 2)).toBe(false)
    expect(isPresent(PF_ESCAPED, 3)).toBe(false)
  })
})

describe('dread', () => {
  it('builds faster within 12 m', () => {
    const near = (d: number) => dread({ x: 0, z: 0 }, { x: d, z: 0 })
    expect(dread({ x: 0, z: 0 }, null)).toBe(0)
    expect(near(30)).toBe(0)
    expect(near(0)).toBe(1)
    expect(near(5) - near(7)).toBeGreaterThan(3 * (near(16) - near(18)))
  })
})
