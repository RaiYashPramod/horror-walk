import { describe, expect, it } from 'vitest'
import { ClockSync } from '../src/net/clock'
import type { EntitySnap } from '../src/net/codec'
import { SnapshotBuffer } from '../src/net/snapshots'
import { FakeNet, FRAME_MS, playerSnap, room, snapshot, standing, type NetOptions } from './fakeNet'

const DELAY = 4 // ticks: 2 snapshot intervals with no jitter
const RUNNER = 1
const SPEED = 4.5
const deg = (d: number) => Math.round((d * 65536) / 360)

/** Samples a straight-line runner at 60 fps through the whole client path; returns each frame's z. */
function watchRunner(o: NetOptions, seconds: number, stall?: [from: number, ms: number]) {
  const net = new FakeNet(room(5), standing(2, 2), o)
  net.server.remotes = (tick) => [playerSnap(RUNNER, 1, Math.round((tick * SPEED * 100) / 30) / 100)]
  const sync = new ClockSync()
  const buffer = new SnapshotBuffer()
  net.onSnapshot = (s) => buffer.push(s, net.clock.now)
  if (stall) net.stall(...stall)
  const zs: number[] = []
  let behind = 0
  for (let frame = 0; frame < seconds * 60; frame++) {
    net.clock.advanceTo(frame * FRAME_MS)
    if (frame % 60 === 0) net.ping((sent, serverMs, tick) => sync.onPong(frame, sent, serverMs, tick, net.clock.now))
    if (!sync.synced) continue
    buffer.setDelay(sync.jitterMs, sync.rttMs)
    const now = net.clock.now
    const view = buffer.sample(sync.serverTickAt(now))
    if (!view) continue
    zs.push(view.players.find((p) => p.id === RUNNER)!.z)
    behind = net.server.tickAt(now) - view.viewTick
  }
  return { zs, behind }
}
const jumps = (zs: number[]) => zs.slice(1).map((z, i) => z - zs[i]!)

describe('SnapshotBuffer on a bad link', () => {
  it('moves a runner continuously and never backwards', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { zs, behind } = watchRunner({ latencyMs: 150, jitterMs: 40, lateChance: 0.05, seed }, 30)
      const steps = jumps(zs)
      expect(steps.length).toBeGreaterThan(1500)
      expect(Math.max(...steps)).toBeLessThanOrEqual(0.2)
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(0)
      expect(zs.at(-1)! - zs[0]!).toBeGreaterThan(SPEED * 25)
      // Stop-and-go also has small steps: the runner must be moving in all but a few frames.
      expect(steps.filter((d) => d < 0.01).length / steps.length).toBeLessThan(0.01)
      expect(behind).toBeLessThan(16)
    }
  })

  it('stands still for a late snapshot that holds back the rest, then catches up', () => {
    let frozen = 0
    let frames = 0
    for (let seed = 1; seed <= 20; seed++) {
      const { zs } = watchRunner({ latencyMs: 150, jitterMs: 40, lateChance: 0.05, lateInOrder: true, seed }, 30)
      const steps = jumps(zs)
      expect(Math.max(...steps)).toBeLessThanOrEqual(0.2)
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(0)
      let still = 0
      let longest = 0
      for (const d of steps) {
        still = d < 0.01 ? still + 1 : 0
        longest = Math.max(longest, still)
        if (still) frozen++
      }
      frames += steps.length
      // Nothing arrives for 400 ms and the delay covers only part of that.
      expect(longest * FRAME_MS).toBeLessThanOrEqual(400)
    }
    expect(frozen / frames).toBeLessThan(0.15)
  })

  it('moves by the same amount in every frame on a clean link, whatever its latency', () => {
    for (const latencyMs of [10, 80, 250]) {
      for (const d of jumps(watchRunner({ latencyMs }, 10).zs)) expect(Math.abs(d - SPEED / 60)).toBeLessThan(0.011)
    }
  })

  it('catches up after a 300 ms stall without a teleport', () => {
    const { zs, behind } = watchRunner({ latencyMs: 100 }, 20, [5000, 300])
    expect(jumps(zs).some((d) => d === 0)).toBe(true)
    expect(Math.max(...jumps(zs))).toBeLessThanOrEqual(0.2)
    expect(Math.min(...jumps(zs))).toBeGreaterThanOrEqual(0)
    expect(behind).toBeLessThan(9)
  })

  it('jumps once to the present after a 2 s stall', () => {
    const { zs, behind } = watchRunner({ latencyMs: 100 }, 20, [5000, 2000])
    expect(jumps(zs).filter((d) => d > 0.2)).toHaveLength(1)
    expect(behind).toBeLessThan(9)
  })
})

describe('SnapshotBuffer.sample', () => {
  const buffer = (...snaps: Parameters<typeof snapshot>[]) => {
    const b = new SnapshotBuffer()
    for (const s of snaps) b.push(snapshot(...s), 0)
    return b
  }

  it('is null with no snapshots', () => {
    expect(new SnapshotBuffer().sample(100)).toBeNull()
  })

  it('interpolates position, yaw and pitch at serverTick minus the delay', () => {
    const b = buffer([10, [playerSnap(1, 1, 2, { pitch: 0 })]], [12, [playerSnap(1, 2, 4, { yaw: 1000, pitch: 100 })]])
    const view = b.sample(11 + DELAY)!
    expect(view.players).toHaveLength(1)
    expect(view.players[0]).toMatchObject({ id: 1, x: 1.5, z: 3, yaw: 500, pitch: 50 })
    expect(view.viewTick).toBe(11)
  })

  it('turns from 350° to 10° through 0°', () => {
    const a = [playerSnap(1, 0, 0, { yaw: deg(350) })]
    const b = [playerSnap(1, 0, 0, { yaw: deg(10) })]
    const buf = buffer([10, a], [12, b])
    const seen = [10.25, 10.5, 11, 11.5, 11.75].map((t) => (buf.sample(t + DELAY)!.players[0]!.yaw * 360) / 65536)
    ;[352.5, 355, 0, 5, 7.5].forEach((want, i) => {
      const off = Math.abs(seen[i]! - want)
      expect(Math.min(off, 360 - off)).toBeLessThan(0.02)
      expect(seen[i]).toBeLessThan(360)
    })
    expect((buffer([10, b], [12, a]).sample(11.5 + DELAY)!.players[0]!.yaw * 360) / 65536).toBeCloseTo(355, 1)
  })

  it('holds players that are in only one of the two snapshots', () => {
    const b = buffer([10, [playerSnap(1, 5, 5), playerSnap(3, 1, 1)]], [12, [playerSnap(2, 8, 9), playerSnap(3, 2, 1)]])
    for (const t of [10.5, 11, 11.5]) {
      const { players } = b.sample(t + DELAY)!
      expect(players).toHaveLength(3)
      expect(players.find((p) => p.id === 1)).toMatchObject({ x: 5, z: 5 })
      expect(players.find((p) => p.id === 2)).toMatchObject({ x: 8, z: 9 })
      expect(players.find((p) => p.id === 3)!.x).toBeCloseTo(1 + (t - 10) / 2, 6)
    }
    expect(b.sample(12 + DELAY)!.players.map((p) => p.id)).toEqual([2, 3])
  })

  it('interpolates the entity, and holds it when it appears or vanishes', () => {
    const ent = (x: number, state: number): EntitySnap => ({ state, floor: 0, x, z: 0, yaw: 0, feeding: state === 5 })
    const b = buffer([10, [], { entity: ent(1, 3) }], [12, [], { entity: ent(2, 5) }], [14, []], [16, [], { entity: ent(9, 1) }])
    expect(b.sample(11 + DELAY)!.entity).toMatchObject({ x: 1.5, state: 3, feeding: false })
    expect(b.sample(13 + DELAY)!.entity).toMatchObject({ x: 2, state: 5, feeding: true })
    expect(b.sample(14 + DELAY)!.entity).toBeNull()
    expect(b.sample(15 + DELAY)!.entity).toMatchObject({ x: 9, state: 1 })
  })

  it('freezes on the newest snapshot when dry', () => {
    const b = buffer([10, [playerSnap(1, 0, 0)]], [12, [playerSnap(1, 1, 0)]])
    b.sample(12 + DELAY)
    expect(b.stalled).toBe(false)
    for (let t = 12.2; t < 60; t += 0.5) {
      const view = b.sample(t + DELAY)!
      expect(view.players[0]).toMatchObject({ x: 1, z: 0 })
      expect(view.viewTick).toBe(12)
      expect(b.stalled).toBe(t - 12 > 7.5)
    }
  })

  it('holds the oldest snapshot when asked for a time before it', () => {
    const view = buffer([10, [playerSnap(1, 3, 3)]], [12, [playerSnap(1, 4, 3)]]).sample(0)!
    expect(view.players[0]).toMatchObject({ x: 3 })
    expect(view.viewTick).toBe(10)
  })

  it('orders late snapshots, and ignores duplicates and any over 1 s old', () => {
    const at = (x: number) => [playerSnap(1, x, 0)]
    const b = buffer([40, at(4)], [44, at(8)], [42, at(5)], [42, at(99)], [13, at(77)])
    expect(b.sample(12 + DELAY)!.players[0]!.x).toBe(4)
    expect(b.sample(41 + DELAY)!.players[0]!.x).toBe(4.5)
    expect(b.sample(43 + DELAY)!.players[0]!.x).toBe(6.5)
  })

  it('does not bend a move that is already on screen when its middle arrives late', () => {
    const b = buffer([10, [playerSnap(1, 0, 0)]], [14, [playerSnap(1, 4, 0)]])
    expect(b.sample(13 + DELAY)!.players[0]!.x).toBe(3)
    b.push(snapshot(12, [playerSnap(1, 0, 0)]), 0)
    expect(b.sample(13 + DELAY)!.players[0]!.x).toBe(3)
  })

  it('starts over after reset, even at an earlier tick', () => {
    const b = buffer([1000, [playerSnap(1, 1, 1)]])
    b.sample(1000)
    b.reset()
    expect(b.sample(5)).toBeNull()
    b.push(snapshot(2, [playerSnap(1, 7, 7)]), 0)
    expect(b.sample(2 + DELAY)!.players[0]!.x).toBe(7)
  })
})

describe('SnapshotBuffer delay', () => {
  it('moves toward 2 intervals + 2 × jitter, clamped, by at most 5 ms per 100 ms', () => {
    const b = new SnapshotBuffer()
    b.push(snapshot(0, []), 0)
    expect(b.delayMs).toBeCloseTo(133.33, 1)
    b.setDelay(0, 0)
    const ease = (jitter: number, seconds: number, from: number) => {
      b.setDelay(jitter, 0)
      for (let t = 0; t <= seconds * 30; t += 0.5) {
        const before = b.delayMs
        b.sample(from + t)
        expect(Math.abs(b.delayMs - before)).toBeLessThanOrEqual((5 / 100) * (0.5 * 1000) / 30 + 1e-9)
      }
      return b.delayMs
    }
    expect(ease(500, 1, 0)).toBeCloseTo(183.33, 1)
    expect(ease(500, 4, 30)).toBeCloseTo(300, 6)
    expect(ease(20, 4, 150)).toBeCloseTo(173.33, 1)
  })

  it('adds the one-way latency, and takes the first value at once', () => {
    const b = new SnapshotBuffer()
    b.setDelay(500, 200)
    expect(b.delayMs).toBeCloseTo(400, 6)
    b.setDelay(0, 200)
    expect(b.delayMs).toBeCloseTo(400, 6)
    b.reset()
    b.setDelay(0, 200)
    expect(b.delayMs).toBeCloseTo(233.33, 1)
  })
})

it('sample reuses its containers', () => {
  const b = new SnapshotBuffer()
  const entity: EntitySnap = { state: 1, floor: 0, x: 0, z: 0, yaw: 0, feeding: false }
  for (let tick = 0; tick <= 30; tick += 2) b.push(snapshot(tick, [playerSnap(1, tick, 0), playerSnap(2, 0, tick)], { entity }), 0)
  const first = b.sample(DELAY)!
  const { players, entity: ent } = first
  const [p1, p2] = players
  for (let i = 0; i < 1000; i++) {
    const view = b.sample(DELAY + (i * 30) / 1000)!
    expect(view).toBe(first)
    expect(view.players).toBe(players)
    expect(view.players[0]).toBe(p1)
    expect(view.players[1]).toBe(p2)
    expect(view.entity).toBe(ent)
  }
})
