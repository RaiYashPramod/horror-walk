import { describe, expect, it } from 'vitest'
import { direct, exitRaised, isFinal, OPENING, retryDue, screenFor, shutterRaised, type Seen, type Situation, type Stage } from '../src/game/director'
import type { GameEvent } from '../src/net/codec'
import { playerSnap } from './fakeNet'

const ME = 2
const seen = (now: number, over: Partial<Seen> = {}): Seen => ({ now, epoch: 1, live: true, me: ME, phase: 2, outcome: 'inside', events: [], ...over })
const run = (...frames: Seen[]): Stage => frames.reduce(direct, direct(OPENING, seen(0)))
const caught: GameEvent = { kind: 'caught', player: ME }
const escaped: GameEvent = { kind: 'escaped', player: ME, secondsLeft: 7 }

describe('direct', () => {
  it('returns the same stage while nothing happens', () => {
    const stage = run(seen(10))
    expect(direct(stage, seen(20))).toBe(stage)
  })

  it.each([
    ['caught', caught, null],
    ['escaped', escaped, 7],
  ] as const)('starts %s once, whether the event or the snapshot comes first', (kind, ev, secondsLeft) => {
    const eventFirst = run(seen(10), seen(20, { events: [ev] }), seen(30, { outcome: kind }), seen(40, { outcome: kind }))
    expect(eventFirst.scene).toEqual({ kind, since: 20, secondsLeft })
    const snapshotFirst = run(seen(10), seen(20, { outcome: kind }))
    expect(snapshotFirst.scene).toEqual({ kind, since: 20, secondsLeft: null })
    expect(direct(snapshotFirst, seen(30, { outcome: kind, events: [ev] })).scene).toEqual({ kind, since: 20, secondsLeft })
    expect(run(seen(10), seen(20, { outcome: kind, events: [ev] })).scene).toEqual({ kind, since: 20, secondsLeft })
  })

  it('does not start it again after it has ended, but does in the next round', () => {
    const over = run(seen(10), seen(20, { outcome: 'caught' }), seen(6000, { outcome: 'caught' }))
    expect(over.scene).toBeNull()
    expect(direct(over, seen(6010, { outcome: 'caught', events: [caught] })).scene).toBeNull()
    const again = [seen(7000, { phase: 0, outcome: 'lobby' }), seen(8000), seen(9000, { events: [caught] })].reduce(direct, over)
    expect(again.scene).toMatchObject({ kind: 'caught', since: 9000 })
  })

  it('forgets the catch of one whose place somebody new has, and tells of theirs', () => {
    const at = (now: number, over: Partial<Seen>) => seen(now, { players: [playerSnap(0, 1, 1)], ghost: { x: 1, z: 2 }, timeLeftS: 99, out: 0, ...over })
    const first: GameEvent = { kind: 'caught', player: 0 }
    const once = run(at(10, {}), at(20, { events: [first], out: 1 }))
    expect(once.catches).toHaveLength(1)
    const joined = direct(once, at(9000, { events: [{ kind: 'joined', player: 0 }] }))
    expect(joined.catches).toEqual([])
    expect(direct(joined, at(9500, { events: [first] })).catches).toMatchObject([{ player: 0, since: 9500 }])
  })

  it('starts none for whoever has not been warned, nor later for the same catch, but still lets them out', () => {
    const unwarned = { warned: false }
    for (const first of [{ events: [caught] }, { outcome: 'caught' as const }]) {
      const over = run(seen(10, unwarned), seen(20, { ...unwarned, ...first, out: 1 << ME }), seen(30, { ...unwarned, outcome: 'caught', out: 1 << ME }))
      expect([over.scene, over.catches]).toEqual([null, []])
      expect(direct(over, seen(40, { outcome: 'caught', events: [caught], out: 1 << ME })).scene).toBeNull()
    }
    expect(run(seen(10, unwarned), seen(20, { ...unwarned, events: [escaped] })).scene).toMatchObject({ kind: 'escaped' })
  })

  it('ignores what happens to others, and an outcome that was there from the start', () => {
    expect(run(seen(10, { events: [{ kind: 'caught', player: 1 }] })).scene).toBeNull()
    const joined = [seen(0, { outcome: null }), seen(10, { outcome: null }), seen(20, { outcome: 'caught' }), seen(30, { outcome: 'caught' })]
    expect(joined.reduce(direct, OPENING).scene).toBeNull()
  })

  it('drops everything when the epoch changes, with that frame\'s events', () => {
    const stage = run(seen(10, { events: [caught] }), seen(20, { epoch: 2, events: [caught, { kind: 'lightsFail', stage: 1 }] }))
    expect(stage).toEqual({ ...OPENING, epoch: 2 })
  })

  it('stutters the tubes of the stage before for a second', () => {
    const stage = run(seen(10, { events: [{ kind: 'lightsFail', stage: 2 }] }))
    expect(stage.failing).toEqual({ since: 10, stage: 1 })
    expect(direct(stage, seen(1009)).failing).not.toBeNull()
    expect(direct(stage, seen(1010)).failing).toBeNull()
  })

  it('raises the shutter only from the countdown', () => {
    const last: GameEvent[] = [{ kind: 'countdown', seconds: 1 }]
    const stage = run(seen(10, { phase: 1, outcome: 'lobby', events: last }))
    expect(stage.shutterFrom).toBe(10)
    expect(direct(stage, seen(20, { phase: 0, outcome: 'lobby' })).shutterFrom).toBeNull()
    expect(run(seen(10, { phase: 0, outcome: 'lobby', events: last })).shutterFrom).toBeNull()
  })
})

describe('exitRaised', () => {
  it('takes 2.5 s to open for whoever saw it shut, and none for whoever comes to it open', () => {
    expect(exitRaised(null, false, 16)).toBe(0)
    let up: number | null = exitRaised(0, true, 100)
    expect(up).toBeCloseTo(0.04)
    for (let i = 0; i < 24; i++) up = exitRaised(up, true, 100)
    expect(up).toBeCloseTo(1)
    expect(exitRaised(up, true, 100)).toBe(1)
    expect(exitRaised(null, true, 16)).toBe(1)
    expect(exitRaised(1, false, 16)).toBe(0)
  })
})

describe('shutterRaised', () => {
  it('is up while the server has the gate open, and on its way in the countdown', () => {
    expect([0, 1, 2, 3].map((phase) => shutterRaised(false, phase, null, 500))).toEqual([0, 0, 0, 0])
    expect([0, 1, 2, 3].map((phase) => shutterRaised(false, phase, 0, 500))).toEqual([0, 0.5, 0, 0])
    expect([0, 1, 2, 3].map((phase) => shutterRaised(true, phase, null, 500))).toEqual([1, 1, 1, 1])
    expect(shutterRaised(false, 1, 0, 5000)).toBe(1)
  })
})

describe('screenFor', () => {
  const at = (over: Partial<Situation> = {}) =>
    screenFor({
      now: 0, status: 'open', closeReason: null, rejectReason: null, badMap: false, joined: true, entered: true, scene: null, phase: 2, outcome: 'inside', countdown: 0,
      names: [], results: null, touch: false, choice: true, ...over,
    })

  it('puts a broken connection before everything else', () => {
    const scene = { kind: 'caught', since: -3000, secondsLeft: null } as const
    expect(at({ scene, status: 'reconnecting' }).kind).toBe('reconnecting')
    expect(at({ status: 'closed', closeReason: 'takenOver' })).toEqual({ kind: 'rejected', text: 'Playing in another tab', note: 'If you play here, the other tab stops.', action: 'Play here', over: true })
    expect(at({ status: 'rejected', rejectReason: 1 })).toMatchObject({ kind: 'rejected', text: 'The game is full.', action: 'Check now' })
    expect(at({ status: 'rejected' })).toMatchObject({ kind: 'rejected', text: 'This page is out of date.', action: 'Reload the page', over: true })
    expect(at({ joined: false }).kind).toBe('connecting')
  })

  it('puts the start page behind the words only until there has been a picture', () => {
    for (const over of [{ joined: false }, { entered: false }, { status: 'reconnecting' }] as Partial<Situation>[]) {
      expect(at({ ...over, fresh: true })).toMatchObject({ front: true })
      expect(at({ ...over, fresh: false })).not.toHaveProperty('front')
    }
  })

  it('waits for the maze, and says so when it is of no use', () => {
    expect(at({ entered: false })).toEqual({ kind: 'entering' })
    expect(at({ badMap: true, status: 'reconnecting' })).toEqual({ kind: 'reconnecting', text: 'Could not load the maze. Reconnecting…' })
    expect(isFinal(at({ badMap: true, status: 'reconnecting' }))).toBe(false)
  })

  it('ends the game in a tab that was taken over or is out of date, but not at a full lobby', () => {
    expect(isFinal(at({ status: 'closed', closeReason: 'takenOver' }))).toBe(true)
    expect(isFinal(at({ status: 'rejected', rejectReason: 2 }))).toBe(true)
    expect(isFinal(at({ status: 'rejected', rejectReason: 1 }))).toBe(false)
    expect(isFinal(at({ status: 'reconnecting' }))).toBe(false)
  })

  it('asks a full lobby again every 10 s, and nothing else', () => {
    const full = at({ status: 'rejected', rejectReason: 1 })
    expect(retryDue(full, 9999)).toBe(false)
    expect(retryDue(full, 10_000)).toBe(true)
    expect(retryDue(at({ status: 'closed', closeReason: 'takenOver' }), 60_000)).toBe(false)
    expect(retryDue(at({ joined: false }), 60_000)).toBe(false)
  })

  it('lets a scene finish before the results', () => {
    const results = { rows: [], teamScore: 0 }
    const scene = { kind: 'escaped', since: 0, secondsLeft: 4 } as const
    expect(at({ phase: 3, results, scene }).kind).toBe('none')
    expect(at({ phase: 3, results, scene, now: 2000 })).toEqual({ kind: 'escaped', secondsLeft: 4 })
    expect(at({ phase: 3, results }).kind).toBe('results')
    expect(at({ phase: 3 }).kind).toBe('roundOver')
  })

  it('tells spectators why, and how to look around', () => {
    expect(at().kind).toBe('none')
    expect(at({ outcome: 'spectating' })).toEqual({ kind: 'spectating', text: 'Round in progress — you’ll join the next one' })
    expect(at({ outcome: 'caught', touch: true })).toEqual({ kind: 'spectating', text: 'Tap left or right to watch someone else' })
    expect(at({ outcome: 'caught', choice: false })).toEqual({ kind: 'none' })
  })
})
