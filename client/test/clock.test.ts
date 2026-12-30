import { describe, expect, it } from 'vitest'
import { ClockSync } from '../src/net/clock'
import { FakeNet, prng, room, standing, TICK_MS } from './fakeNet'

/** Pings once a second for `seconds`, checking the estimate at 60 fps once synced. */
function run(o: { latencyMs: number; jitterMs?: number; seed?: number }, seconds: number, startMs = -12_345) {
  const net = new FakeNet(room(5), standing(2, 2), o, startMs)
  const sync = new ClockSync()
  let worst = 0
  let last = -Infinity
  for (let frame = 0; frame < seconds * 60; frame++) {
    net.clock.advanceTo((frame * 1000) / 60)
    if (frame % 60 === 0) {
      net.ping((sent, serverMs, tick) => sync.onPong(frame, sent, serverMs, tick, net.clock.now))
    }
    if (!sync.synced) continue
    const now = net.clock.now
    const tick = sync.serverTickAt(now)
    expect(tick).toBeGreaterThanOrEqual(last)
    last = tick
    worst = Math.max(worst, Math.abs(tick - net.server.tickAt(now)))
  }
  return { sync, worst, net }
}

/** A pong with a symmetric `rtt` from a server whose tick 0 was at client time 0. */
function pong(sync: ClockSync, nonce: number, now: number, rtt: number, shiftMs = 0) {
  const serverMs = now - rtt / 2 + shiftMs
  sync.onPong(nonce, now - rtt, serverMs, Math.floor(serverMs / TICK_MS + 1e-6), now)
}

describe('ClockSync', () => {
  it('is within one tick on a symmetric 80 ms link', () => {
    const { sync, worst } = run({ latencyMs: 80 }, 20)
    expect(worst).toBeLessThanOrEqual(1)
    expect(sync.rttMs).toBeCloseTo(160, 3)
    expect(sync.jitterMs).toBeCloseTo(0, 3)
  })

  it('is within two ticks with ±40 ms of jitter and never runs backwards', () => {
    for (let seed = 1; seed <= 20; seed++) {
      expect(run({ latencyMs: 80, jitterMs: 40, seed }, 30).worst).toBeLessThanOrEqual(2)
    }
  })

  it('is synced after three samples', () => {
    const sync = new ClockSync()
    pong(sync, 1, 1000, 100)
    pong(sync, 2, 2000, 100)
    expect(sync.synced).toBe(false)
    pong(sync, 3, 3000, 100)
    expect(sync.synced).toBe(true)
  })

  it('ignores a repeated pong and one from the future', () => {
    const sync = new ClockSync()
    for (let i = 0; i < 5; i++) pong(sync, 1, 1000, 100)
    sync.onPong(2, 2000, 1000, 30, 1500)
    sync.onPong(3, 2000, 1000, 30, 1500)
    expect(sync.synced).toBe(false)
  })

  it('does not move for one 2 s outlier', () => {
    const sync = new ClockSync()
    for (let i = 1; i <= 5; i++) pong(sync, i, i * 1000, 160)
    const before = sync.serverTickAt(5000)
    // All of the extra delay on one leg: taken at face value it would shift the clock by 920 ms.
    sync.onPong(6, 5000, 5080, 152, 7000)
    expect(sync.serverTickAt(7000) - before).toBeCloseTo(60, 6)
    expect(sync.rttMs).toBeCloseTo(160, 6)
  })

  it('reports the median rtt and the mean absolute deviation of the last 8', () => {
    const sync = new ClockSync()
    pong(sync, 0, 1000, 900)
    ;[100, 100, 100, 100, 200, 200, 200, 200].forEach((rtt, i) => pong(sync, i + 1, 2000 + i * 1000, rtt))
    expect(sync.rttMs).toBeCloseTo(150, 6)
    expect(sync.jitterMs).toBeCloseTo(50, 6)
  })

  it('slews back over a small error without reversing', () => {
    const sync = new ClockSync()
    pong(sync, 1, 1000, 200)
    let last = sync.serverTickAt(1000)
    pong(sync, 2, 1000, 100, -90)
    for (let now = 1000; now < 4000; now += 10) {
      const tick = sync.serverTickAt(now)
      expect(tick).toBeGreaterThanOrEqual(last)
      last = tick
    }
    expect(Math.abs(last - (3990 - 90) / TICK_MS)).toBeLessThanOrEqual(1)
  })

  it('jumps over a large error', () => {
    const sync = new ClockSync()
    pong(sync, 1, 1000, 200)
    sync.serverTickAt(1000)
    pong(sync, 2, 1010, 100, -400)
    expect(Math.abs(sync.serverTickAt(1010) - 610 / TICK_MS)).toBeLessThanOrEqual(1)
  })

  it('follows a server that dropped ticks at the next pong', () => {
    const sync = new ClockSync()
    for (let i = 1; i <= 8; i++) pong(sync, i, i * 1000, 100)
    sync.serverTickAt(8000)
    sync.onPong(9, 8900, 8950, Math.floor(8950 / TICK_MS) - 20, 9000)
    expect(Math.abs(sync.serverTickAt(9000) - (9000 / TICK_MS - 20))).toBeLessThanOrEqual(1)
  })

  it('keeps running on the old estimate after reset, then follows the new server', () => {
    const sync = new ClockSync()
    for (let i = 1; i <= 8; i++) pong(sync, i, i * 1000, 100)
    const before = sync.serverTickAt(8000)
    sync.reset()
    expect(sync.synced).toBe(false)
    expect(sync.serverTickAt(9000) - before).toBeCloseTo(30, 6)
    pong(sync, 1, 10_000, 100, -9000)
    expect(Math.abs(sync.serverTickAt(10_000) - 30)).toBeLessThanOrEqual(1)
  })

  it('holds with random timings that stay within the slew range', () => {
    const rand = prng(9)
    const sync = new ClockSync()
    let last = -Infinity
    for (let i = 0; i < 2000; i++) {
      const now = 1000 + i * 16
      if (i % 60 === 0) pong(sync, i, now, 100 + rand() * 80, rand() * 60 - 30)
      const tick = sync.serverTickAt(now)
      expect(tick).toBeGreaterThanOrEqual(last)
      last = tick
    }
  })
})
