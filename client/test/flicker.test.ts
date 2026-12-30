import { describe, expect, it } from 'vitest'
import { CALM_MS, CalmLamps, calmLevel, falter, flicker, IGNITE_SLOTS, ignite, SLOT_MS } from '../src/render/lightPlan'
import { flashes } from './flashes'

const SEED = 7
const SAMPLES = 10_000
/** By slot. */
const series = (light: number, proximity: number, seed = SEED) =>
  Array.from({ length: SAMPLES }, (_, i) => flicker(light, i, seed, proximity))
const share = (xs: number[], test: (x: number) => boolean) => xs.filter(test).length / xs.length
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

describe('flicker', () => {
  it('is a pure function of its arguments', () => {
    expect(series(3, 0.6)).toEqual(series(3, 0.6))
  })

  it.each([0, 1, 17, 39])('light %i is steady far from the threat, with rare dips', (light) => {
    const far = series(light, 0)
    const dips = share(far, (b) => b < 0.5)
    expect(dips).toBeGreaterThan(0)
    expect(dips).toBeLessThan(0.02)
    expect(mean(far.filter((b) => b >= 0.5))).toBeGreaterThan(0.95)
  })

  it.each([0, 1, 17, 39])('light %i is mostly off next to the threat', (light) => {
    expect(share(series(light, 1), (b) => b < 0.5)).toBeGreaterThan(0.6)
  })

  it('gets darker as the threat nears', () => {
    for (const light of [0, 5, 23]) {
      const means = [0, 0.25, 0.5, 0.75, 1].map((p) => mean(series(light, p)))
      for (let i = 1; i < means.length; i++) expect(means[i]).toBeLessThan(means[i - 1]!)
    }
  })

  it('has long dark stretches near the threat, not just single-slot blinks', () => {
    const longest = (xs: number[]) => {
      let run = 0
      return Math.max(...xs.map((b) => (run = b < 0.5 ? run + 1 : 0)))
    }
    expect(longest(series(2, 1)) * SLOT_MS).toBeGreaterThanOrEqual(1500)
    expect(longest(series(2, 0))).toBeLessThanOrEqual(3)
    // Longer the nearer it is, so that it warns.
    const dark = (p: number) => {
      const spells = series(2, p).map((b) => (b < 0.5 ? 'x' : '.')).join('').match(/x+/g)!
      return mean(spells.map((spell) => spell.length))
    }
    expect(dark(0.6)).toBeGreaterThan(dark(0.3))
    expect(dark(0.9)).toBeGreaterThan(1.3 * dark(0.6))
  })

  it('stays within 0..1, also for out-of-range proximity', () => {
    for (const p of [-1, 0, 0.3, 0.7, 1, 2]) {
      for (const b of series(4, p)) {
        expect(b).toBeGreaterThanOrEqual(0)
        expect(b).toBeLessThanOrEqual(1)
      }
    }
  })

  it('differs between lights and between seeds', () => {
    expect(series(1, 0.5)).not.toEqual(series(2, 0.5))
    expect(series(1, 0.5)).not.toEqual(series(1, 0.5, SEED + 1))
  })
})

describe('falter', () => {
  const slow = (light: number) => Array.from({ length: 2000 }, (_, i) => falter(light, i, SEED))

  it('is out for a good part of the time, in spells of seconds rather than blinks', () => {
    for (const light of [0, 5, 23]) {
      const xs = slow(light)
      expect(share(xs, (b) => b < 0.1)).toBeGreaterThan(0.1)
      expect(share(xs, (b) => b < 0.1)).toBeLessThan(0.5)
      const changes = xs.filter((b, i) => i > 0 && b < 0.1 !== xs[i - 1]! < 0.1).length
      // Never more than one a second, however the noise falls.
      expect(changes).toBeLessThan((2000 * SLOT_MS) / 1000)
      expect(Math.max(...xs)).toBeLessThanOrEqual(1)
    }
  })
})

describe('ignite', () => {
  it('stutters for about half a second, from the next slot on, and then stays lit', () => {
    const start = Array.from({ length: 40 }, (_, light) => Array.from({ length: IGNITE_SLOTS }, (_, i) => ignite(light, i, SEED)))
    for (const [first] of start) expect(first).toBeLessThan(0.1)
    const stutter = start.flatMap((xs) => xs.slice(1))
    expect(share(stutter, (b) => b < 0.1)).toBeGreaterThan(0.2)
    expect(share(stutter, (b) => b > 0.8)).toBeGreaterThan(0.2)
    for (const age of [IGNITE_SLOTS, 1e6, -1]) expect(ignite(3, age, SEED)).toBe(1)
    expect(IGNITE_SLOTS * SLOT_MS).toBeLessThan(600)
  })
})

describe('no more than three flashes in any second', () => {
  const STEP = 10
  const FOR = 120_000
  const over = (level: (slot: number) => number) => Array.from({ length: FOR / STEP }, (_, i) => level(Math.floor((i * STEP) / SLOT_MS)))

  it.each([['flicker', false], ['flicker and falter', true]])('of one lamp or of the nearest together: %s, at any distance', (_, faulty) => {
    for (let p = 0; p <= 1; p += 0.05) {
      const lamps = Array.from({ length: 8 }, (_, light) => over((slot) => flicker(light, slot, SEED, p) * (faulty ? falter(light, slot, SEED) : 1)))
      for (const lamp of lamps) expect(flashes(lamp, STEP)).toBeLessThanOrEqual(3)
      for (let n = 2; n <= lamps.length; n++) {
        const together = lamps[0]!.map((_, i) => lamps.slice(0, n).reduce((sum, lamp) => sum + lamp[i]!, 0))
        // Judged against one lamp's range as well: the others may be dimmer in the picture.
        for (const range of [1, n]) expect(flashes(together, STEP, range), `${n} at ${p}`).toBeLessThanOrEqual(3)
      }
    }
  })
})

describe('for whoever asked for less', () => {
  const FRAME = 1000 / 60
  /** Lamp by lamp, `ms` of frames with `near(t)` as the threat's nearness and `power(t)` as whether they are lit. */
  const run = (ms: number, near: (t: number) => number, { power = (_: number): boolean => true, faulty = false, frame = FRAME } = {}) => {
    const lamps = new CalmLamps(40)
    const out = Array.from({ length: 40 }, () => [] as number[])
    for (let t = 0; t < ms; t += frame) {
      if (lamps.tick(frame)) for (let i = 0; i < 40; i++) lamps.next(i, power(t) ? calmLevel(i, Math.floor(t / CALM_MS), SEED, near(t), faulty) : 0)
      out.forEach((xs, i) => xs.push(lamps.at(i)))
    }
    return out
  }
  /** The most times in any one second that the brightness turns, however little it moves. */
  const turns = (xs: number[]) => {
    const at: number[] = []
    let way = 0
    for (let i = 1; i < xs.length; i++) {
      const d = xs[i]! - xs[i - 1]!
      if (Math.abs(d) < 1e-6) continue
      if (way && Math.sign(d) !== way) at.push(i * FRAME)
      way = Math.sign(d)
    }
    return Math.max(0, ...at.map((t) => at.filter((u) => u >= t && u < t + 1000).length))
  }
  const steps = (xs: number[]) => Math.max(...xs.slice(1).map((v, i) => Math.abs(v - xs[i]!)))

  const HELD: [string, (t: number) => number][] = [0, 0.5, 1].map((p) => [`held at ${p}`, () => p])
  const MOVING: [string, (t: number) => number][] = [
    ['rising', (t) => t / 20_000],
    ['falling', (t) => 1 - t / 20_000],
    ['wobbling', (t) => 0.7 + 0.1 * Math.sin(t / 60)],
    ['forced to nothing and back', (t) => (Math.floor(t / 700) % 2 ? 0 : 0.9)],
  ]
  it.each([...HELD, ...MOVING])('no lamp jumps or stutters with the threat %s', (_, near) => {
    for (const faulty of [false, true]) {
      for (const xs of run(20_000, near, { faulty })) {
        expect(steps(xs)).toBeLessThanOrEqual(0.05)
        expect(turns(xs)).toBeLessThanOrEqual(3)
        expect(Math.min(...xs)).toBeGreaterThanOrEqual(0)
        expect(Math.max(...xs)).toBeLessThanOrEqual(1)
      }
    }
  })

  it('nor when the power comes and goes, nor in a slow frame', () => {
    for (const frame of [FRAME, 50, 100]) {
      const all = run(20_000, () => 0.8, { power: (t) => Math.floor(t / 3000) % 2 === 1, frame })
      for (const xs of all) expect(steps(xs)).toBeLessThanOrEqual(0.05)
      expect(Math.max(...all.flat())).toBeGreaterThan(0.8)
      expect(all[0]!.filter((v) => v === 0).length).toBeGreaterThan(10)
    }
  })

  it('where a lamp is headed changes little with a little of the threat', () => {
    for (let light = 0; light < 40; light++) {
      for (let p = 0; p < 1; p += 0.01) {
        const at = (q: number) => calmLevel(light, 3, SEED, q, false)
        expect(Math.abs(at(p + 0.01) - at(p))).toBeLessThan(0.12)
      }
    }
  })

  it('still tells of the threat: darker the nearer it is, and nearly out at times', () => {
    const [far, half, close] = [0, 0.5, 1].map((p) => run(60_000, () => p)) as [number[][], number[][], number[][]]
    for (const light of [0, 5, 23]) {
      expect(mean(half[light]!)).toBeLessThan(mean(far[light]!))
      expect(mean(close[light]!)).toBeLessThan(mean(half[light]!))
      expect(share(close[light]!, (b) => b < 0.2)).toBeGreaterThan(0.1)
    }
  })
})
